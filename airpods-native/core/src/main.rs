mod freshness;
mod handoff_status;
mod provider_guard;
mod managed_provider;
mod hd_trial;
mod provider_readback;
mod provider_graph;
mod provider_pause;
mod resume_evidence;
use provider_guard::ProviderState;
mod reclaim_admission;
mod phone_advisory;
mod proposal_review;
mod manual_connect;
use phone_advisory::PhoneWatch;
mod local_helper;
use local_helper::{Binding,Evidence,Supervisor};
use handoff_status::HandoffStatus;
use airpods_handoff_recovered::ReadOnlyPolicy;
mod device_information;
mod connection_epoch;
use connection_epoch::Epoch;
use freshness::{Cache,Case,Key};
use std::{collections::BTreeSet,time::Instant};
use std::{collections::BTreeMap, env, ffi::{CString,CStr,c_char,c_void},ptr};
type P=*mut c_void; type S=*const c_char;
const NONE:P=ptr::null_mut();
const OBJECT:&str="org.freedesktop.DBus.ObjectManager";
const PROPS:&str="org.freedesktop.DBus.Properties";
const LOGIN:&str="org.freedesktop.login1";
const LOGIN_PATH:&str="/org/freedesktop/login1";
const LOGIN_MANAGER:&str="org.freedesktop.login1.Manager";
const DBUS:&str="org.freedesktop.DBus";
const SHELL:&str="org.gnome.Shell";
const API:&str="org.airpodsnative.Observer1";
const PATH:&str="/org/airpodsnative/Observer1";
const EMPTY:&str=r#"{"available":false,"paired_airpods":[],"device_information":null,"connected_airpods_epoch":null}"#;
type Notify=unsafe extern "C" fn(P,S,S,S,S,P,P);
type Method=unsafe extern "C" fn(P,S,S,S,S,P,P,P);
#[repr(C)]
struct Vtable{method:Option<Method>,get:usize,set:usize,padding:[usize;8]}
#[link(name="libgio-2.0.so.0",kind="dylib",modifiers="+verbatim")]
extern "C" {
fn g_dbus_connection_set_exit_on_close(bus:P,exit:i32);
fn g_bus_get_sync(bus:i32,cancel:P,error:*mut P)->P;
fn g_dbus_connection_call_sync(bus:P,dest:S,path:S,iface:S,method:S,args:P,ty:P,flags:i32,ms:i32,cancel:P,error:*mut P)->P;
fn g_dbus_connection_signal_subscribe(bus:P,sender:S,iface:S,member:S,path:S,arg:S,flags:i32,callback:Notify,data:P,free:P)->u32;
fn g_dbus_node_info_new_for_xml(xml:S,error:*mut P)->P;
fn g_dbus_node_info_lookup_interface(info:P,name:S)->P;
fn g_dbus_node_info_unref(info:P);
fn g_dbus_connection_register_object(conn:P,path:S,iface:P,vtable:*const Vtable,data:P,free:P,error:*mut P)->u32;
fn g_dbus_method_invocation_return_value(inv:P,val:P);
fn g_dbus_method_invocation_return_dbus_error(inv:P,name:S,message:S);
fn g_dbus_connection_emit_signal(conn:P,dest:S,path:S,iface:S,member:S,args:P,error:*mut P)->i32;
}
type Closed=unsafe extern "C" fn(P,i32,P,P);
#[link(name="libgobject-2.0.so.0",kind="dylib",modifiers="+verbatim")]
extern "C" {
fn g_signal_connect_data(instance:P,signal:S,handler:Closed,data:P,destroy:P,flags:i32)->std::ffi::c_ulong;
}
#[link(name="libglib-2.0.so.0",kind="dylib",modifiers="+verbatim")]
extern "C" {
fn g_variant_get_variant(v:P)->P;
fn g_variant_unref(v:P); fn g_variant_n_children(v:P)->usize;
fn g_variant_get_child_value(v:P,i:usize)->P;fn g_variant_lookup_value(v:P,key:S,ty:P)->P;
fn g_variant_get_type_string(v:P)->S;fn g_variant_get_string(v:P,len:*mut usize)->S;
fn g_variant_get_boolean(v:P)->i32;fn g_variant_get_byte(v:P)->u8;fn g_variant_get_uint32(v:P)->u32;
fn g_variant_new_boolean(value:i32)->P;fn g_variant_new_string(s:S)->P;fn g_variant_new_uint32(n:u32)->P;
fn g_variant_new_tuple(children:*const P,n:usize)->P;
fn g_main_loop_new(ctx:P,running:i32)->P;fn g_main_loop_run(l:P);
fn g_main_loop_quit(l:P);
fn g_unix_signal_add(n:i32,cb:unsafe extern "C" fn(P)->i32,data:P)->u32;
fn g_idle_add(callback:unsafe extern "C" fn(P)->i32,data:P)->u32;
fn g_timeout_add(delay:u32, callback:unsafe extern "C" fn(P)->i32,data:P)->u32;
fn g_source_remove(id:u32)->i32;
}
fn c(s:&str)->CString {CString::new(s).unwrap()}
fn vtext(s:&str)->P{unsafe{g_variant_new_string(c(s).as_ptr())}}
fn tuple(v:&[P])->P{unsafe{g_variant_new_tuple(v.as_ptr(),v.len())}}
struct V(P);
impl Drop for V{fn drop(&mut self){unsafe{g_variant_unref(self.0)}}}
impl V{
fn new(p:P)->Option<Self>{if p.is_null(){None}else{Some(Self(p))}}
fn count(&self)->usize{unsafe{g_variant_n_children(self.0)}}
fn child(&self,i:usize)->Option<Self>{if i>=self.count(){None}else{V::new(unsafe{g_variant_get_child_value(self.0,i)})}}
fn get(&self,k:&str)->Option<Self>{V::new(unsafe{g_variant_lookup_value(self.0,c(k).as_ptr(),NONE)})}
fn ty(&self,t:&str)->bool{unsafe{CStr::from_ptr(g_variant_get_type_string(self.0)).to_bytes()==t.as_bytes()}}
fn text(&self,t:&str)->Option<String>{self.ty(t).then(||unsafe{CStr::from_ptr(g_variant_get_string(self.0,ptr::null_mut())).to_string_lossy().into_owned()})}
fn field(&self,k:&str,t:&str)->Option<String>{self.get(k)?.text(t)}
fn truth(&self,k:&str)->bool{self.get(k).is_some_and(|v|v.ty("b")&&unsafe{g_variant_get_boolean(v.0)!=0})}
}
fn call(bus:P,dest:&str,path:&str,iface:&str,method:&str,args:P)->Option<V>{
 if bus.is_null(){return None}
 V::new(unsafe{g_dbus_connection_call_sync(bus,c(dest).as_ptr(),c(path).as_ptr(),c(iface).as_ptr(),c(method).as_ptr(),args,NONE,1,2500,NONE,ptr::null_mut())})
}
fn usb(path:&str)->Option<String>{
 let h=path.strip_prefix("/org/bluez/hci")?;
 if h.is_empty() || !h.bytes().all(|b|b.is_ascii_digit()){return None}
 let dev=std::fs::canonicalize(format!("/sys/class/bluetooth/hci{h}/device")).ok()?;
 for a in dev.ancestors().take_while(|a|a.starts_with("/sys/devices")){
 let id=|p|{let v=std::fs::read_to_string(a.join(p)).ok()?;let v=v.trim();(v.len()==4&&v.bytes().all(|x|x.is_ascii_hexdigit())).then(||v.to_ascii_lowercase())};
 if let (Some(v),Some(p))=(id("idVendor"),id("idProduct")){return Some(format!("{v}:{p}"))}
 }
 None
}
fn transport(connected:bool,states:&[String])->&'static str{
 if !connected||states.is_empty(){return "unknown"}
 if states.iter().any(|s|s=="active"){return "active"}
 if states.iter().all(|s|s=="idle"){return "idle"}
 if states.iter().all(|s|s=="idle"||s=="pending"){return "pending"}
 "unknown"
}
#[derive(Clone, Copy, PartialEq, Eq)]
struct Reading { percentage:Option<u8>, charging:Option<bool> }
type Components=BTreeMap<&'static str,Option<Reading>>;
fn record_component(c:&mut Components,id:&'static str,value:Reading){
 let slot=c.entry(id).or_insert(Some(value));
 if *slot!=Some(value){*slot=None}
}
fn component_json(c:Option<&Components>,stale:Option<u8>)->String{
 let mut entries:Vec<_>=c.into_iter().flatten().filter_map(|(id,v)|v.map(|v|format!(r#""{id}":{{"percentage":{},"charging":{}}}"#,v.percentage.map(|v|v.to_string()).unwrap_or_else(||"null".into()),v.charging.map(|v|v.to_string()).unwrap_or_else(||"null".into())))).collect();
 if let Some(p)=stale{entries.push(format!(r#""case":{{"percentage":{p},"charging":null,"stale":true}}"#));}
 if entries.is_empty(){String::new()}else{format!(r#","battery_components":{{{}}}"#,entries.join(","))}
}
fn named_owner(bus:P,name:&str)->Option<String>{
 let reply=call(bus,DBUS,"/org/freedesktop/DBus",DBUS,"GetNameOwner",tuple(&[vtext(name)]))?;
 let name=reply.child(0)?.text("s")?;
 let (a,b)=name.strip_prefix(':')?.split_once('.')?;
 [a,b].iter().all(|s|!s.is_empty()&&s.bytes().all(|x|x.is_ascii_digit())).then_some(name)
}
fn mac(v:String)->Option<String>{
 let p:Vec<_>=v.split(':').collect();
 (p.len()==6&&p.iter().all(|s|s.len()==2&&s.bytes().all(|b|b.is_ascii_hexdigit()))).then(||v.to_ascii_uppercase())
}
fn pair_key(path:&str,d:&V,addresses:&BTreeMap<String,String>)->Option<Key>{
 if !d.field("Name","s").is_some_and(|v|v.to_ascii_lowercase().contains("airpods")){return None}
 let adapter=d.field("Adapter","o")?;
 let number=adapter.strip_prefix("/org/bluez/hci")?;
 if number.is_empty()||!number.bytes().all(|b|b.is_ascii_digit()){return None}
 let addr=mac(d.field("Address","s")?)?;
 if path!=format!("{adapter}/dev_{}",addr.replace(':',"_")){return None}
 Some(Key{path:path.into(),adapter_addr:addresses.get(&adapter)?.clone(),adapter,device_addr:addr})
}
fn scan(bus:P,cache:&mut Cache,epoch:&mut Epoch,now:Instant)->Option<(Snapshot,bool)>{
 let owner=named_owner(bus,"org.bluez")?;
 let data=call(bus,&owner,"/",OBJECT,"GetManagedObjects",NONE)?;
 if named_owner(bus,"org.bluez").as_deref()!=Some(owner.as_str()){return None}
 cache.owner(&owner);
 if !data.ty("(a{oa{sa{sv}}})"){return None}
 let records=data.child(0)?;
 let mut addresses=BTreeMap::new();
 let mut duplicate=BTreeSet::new();
 let mut paths=BTreeSet::new();
 for i in 0..records.count(){
  let e=records.child(i)?;let p=e.child(0)?.text("o")?;let ifaces=e.child(1)?;
  if !paths.insert(p.clone()){duplicate.insert(p.clone());}
  if let Some(addr)=ifaces.get("org.bluez.Adapter1").and_then(|a|a.field("Address","s")).and_then(mac){
   addresses.insert(p,addr);
  }
 }
 addresses.retain(|p,_|!duplicate.contains(p));
 let mut rows=Vec::new();let mut invalid_cases=BTreeSet::new();
 let mut components:BTreeMap<String,Components>=BTreeMap::new();
 let mut states:BTreeMap<String,Vec<String>>=BTreeMap::new();
 for i in 0..records.count(){
 let e=records.child(i)?;let p=e.child(0)?.text("o")?;let ifaces=e.child(1)?;
 if let Some(t)=ifaces.get("org.bluez.MediaTransport1"){
 if let Some(d)=t.field("Device","o"){states.entry(d).or_default().push(t.field("State","s").unwrap_or_default())}
 }
 if let Some(b)=ifaces.get("org.bluez.Battery1"){
 if let (Some(parent),Some(id))=(b.field("Device","o"),b.field("Identifier","s")){
 let id=match id.as_str(){"left"=>Some("left"),"right"=>Some("right"),"case"=>Some("case"),_=>None};
 if let Some(id)=id {
 let raw=b.get("Percentage");
 let percentage=raw.as_ref().filter(|v|v.ty("y")).map(|v|unsafe{g_variant_get_byte(v.0)}).filter(|&v|v<=100);
 if id=="case"&&raw.is_some()&&percentage.is_none(){invalid_cases.insert(parent.clone());}
 let charging=b.get("Charging").filter(|v|v.ty("b")).map(|v|unsafe{g_variant_get_boolean(v.0)!=0});
 if percentage.is_some()||charging.is_some(){record_component(components.entry(parent).or_default(),id,Reading{percentage,charging});}
 }
 }
 }
 if let Some(d)=ifaces.get("org.bluez.Device1"){
 if d.truth("Paired")&&["Name","Alias"].iter().any(|k|d.field(k,"s").is_some_and(|v|v.to_lowercase().contains("airpods"))){
 let con=d.truth("Connected");
 let battery=if con {ifaces.get("org.bluez.Battery1").and_then(|b|b.get("Percentage")).filter(|v|v.ty("y")).map(|v|unsafe{g_variant_get_byte(v.0)}).filter(|&p|p<=100)} else{None};
 let key=(!duplicate.contains(&p)).then(||pair_key(&p,&d,&addresses)).flatten();
 rows.push((p,con,battery,d.field("Adapter","o").and_then(|a|usb(&a)),key,d.truth("ServicesResolved")));
 }
 }
 }
 let mut connected=rows.iter().filter(|r|r.1);
 let pair=connected.next().and_then(|r|r.4.clone()).filter(|_|connected.next().is_none());
 let info=pair.as_ref()
  .filter(|key|rows.iter().any(|r|r.5&&r.4.as_ref()==Some(key)))
  .and_then(|key|device_information::project(&records,&duplicate,&key.path))
  .unwrap_or_else(||"null".into());
 let epoch=epoch.observe(pair.as_ref().map(|key|(owner.clone(),key.clone())));
 let binding=epoch.zip(pair).map(|(epoch,key)|Binding{epoch,owner,device:key.path,adapter:key.adapter});
 let epoch_json=epoch.map(|value|format!(r#""{value}""#)).unwrap_or_else(||"null".into());
 let keys=rows.iter().filter_map(|r|r.4.clone()).collect();
 cache.observed(&keys,now);
 let mut show_stale=false;
 let mut out:Vec<_>=rows.into_iter().map(|(p,con,battery,usb,key,_)|{
 let components=components.get(&p);
 let stale=key.as_ref().and_then(|k| {
  let signal=if invalid_cases.contains(&p){Case::Ambiguous}else{match components.and_then(|x|x.get("case")){
   Some(None)=>Case::Ambiguous,
   Some(Some(Reading{percentage:Some(v),..})) if con=>Case::Live(*v),
   Some(Some(_)) if con=>Case::PresentWithoutPercent,
   _=>Case::Missing,
  }};
  cache.case(k,signal,now)
 });
 show_stale|=stale.is_some();
 format!(r#"{{"connected":{con},"battery_percent":{},"transport_state":"{}","adapter_usb_id":{}{}}}"#,
  battery.map(|b|b.to_string()).unwrap_or_else(||"null".into()),
  transport(con,states.get(&p).map(Vec::as_slice).unwrap_or_default()),
  usb.map(|s|format!(r#""{s}""#)).unwrap_or_else(||"null".into()),
  component_json(if con{components}else{None},stale))
 }).collect();
 out.sort();Some((Snapshot{observer:format!(r#"{{"available":true,"paired_airpods":[{}],"device_information":{info},"connected_airpods_epoch":{epoch_json}}}"#,out.join(",")),handoff:HandoffStatus::observing(epoch),binding},show_stale))
}
struct Snapshot {observer:String,handoff:HandoffStatus,binding:Option<Binding>}
impl Snapshot {
 fn unavailable()->Self{Self{observer:EMPTY.into(),handoff:HandoffStatus::UNAVAILABLE,binding:None}}
}
struct State{bluez:P,user:P,last:String,handoff:HandoffStatus,policy:ReadOnlyPolicy,provider:ProviderState,provider_watched:bool,readback:provider_readback::Readback,managed:managed_provider::Managed,hd:hd_trial::Hd,local:Supervisor,phone:PhoneWatch,review:proposal_review::Review,connect:manual_connect::Control,main_loop:P,pending:bool,sleeping:bool,login_probe:bool,login_awake:Option<String>,login_recovering:bool,output:Option<Snapshot>,idle:bool,expiry:u32,cache:Cache,epoch:Epoch}
unsafe extern "C" fn method(_:P,sender:S,_:S,iface:S,name:S,args:P,inv:P,data:P){
 let s=&mut *data.cast::<State>();
 let is_handoff=!iface.is_null()&&CStr::from_ptr(iface).to_bytes()==handoff_status::INTERFACE.as_bytes();
 let method=CStr::from_ptr(name).to_bytes();
 if is_handoff&&s.hd.enabled&&matches!(method,b"PrepareHdTrial"|b"ConfirmHdTrial"|b"RefreshHdTrial"|b"StopHdTrial"){
  let sender=(!sender.is_null()).then(||CStr::from_ptr(sender).to_str().ok()).flatten();
  hd_trial::dispatch(s,method,sender,args,inv,data);return
 }
 if is_handoff&&s.readback.ear.enabled&&matches!(method,b"PrepareEarSession"|b"ConfirmEarSession"|b"StopEarSession"){
  let sender=(!sender.is_null()).then(||CStr::from_ptr(sender).to_str().ok()).flatten();
  provider_readback::ear_session_method(s,sender,method,args,inv,data);return
 }
 if is_handoff&&s.managed.enabled&&matches!(method,b"PrepareManagedProvider"|b"ConfirmManagedProvider"|b"ConfirmManagedProviderFamily"|b"StopManagedProvider"){
  let sender=(!sender.is_null()).then(||CStr::from_ptr(sender).to_str().ok()).flatten();
  managed_provider::dispatch(s,method,sender,args,inv,data);return
 }
 if is_handoff&&((s.readback.control.any_conversation()&&matches!(method,b"PrepareProviderConversation"|b"ConfirmProviderConversation"|b"CancelProviderConversation"))||
   (s.readback.control.any_listening()&&matches!(method,b"PrepareProviderListening"|b"ConfirmProviderListening"|b"CancelProviderListening"))){
  let sender=(!sender.is_null()).then(||CStr::from_ptr(sender).to_str().ok()).flatten();
  provider_readback::control_method(s,sender,method,args,inv,data);return
 }
 if is_handoff&&((s.readback.pause.enabled&&matches!(method,b"PrepareWearAutoPause"|b"ConfirmWearAutoPause"|b"StopWearAutoPause"))||
  (s.readback.pause.resume_enabled&&matches!(method,b"PrepareWearPauseAndResume"|b"ConfirmWearPauseAndResume"|b"StopWearPauseAndResume"))){
  let sender=(!sender.is_null()).then(||CStr::from_ptr(sender).to_str().ok()).flatten();
  provider_readback::pause_method(s,sender,method,args,inv);return
 }
 if is_handoff&&s.readback.events&&method==b"StopProviderReadbackEvents"{
  let sender=(!sender.is_null()).then(||CStr::from_ptr(sender).to_str().ok()).flatten();
  provider_readback::stop(s,sender,args,inv);return
 }
 if is_handoff&&s.readback.enabled&&method==b"RefreshProviderReadback"{
  let sender=(!sender.is_null()).then(||CStr::from_ptr(sender).to_str().ok()).flatten();
  provider_readback::refresh(s,sender,args,inv,data);return
 }
 if is_handoff&&s.connect.return_enabled&&matches!(method,b"PrepareReturnShortcut"|b"ConfirmReturnShortcut"|b"CancelReturnShortcut"){
  let sender=(!sender.is_null()).then(||CStr::from_ptr(sender).to_str().ok()).flatten();
  manual_connect::handle_shortcut(s,method,sender,args,inv);return
 }
 if is_handoff&&s.connect.transfer.handback.enabled&&matches!(method,b"PrepareReturnedPlayback"|b"ConfirmReturnedPlayback"|b"CancelReturnedPlayback"){
  let sender=(!sender.is_null()).then(||CStr::from_ptr(sender).to_str().ok()).flatten();
  manual_connect::transfer::handback::method(s,sender,method,args,inv,data);return
 }
 if is_handoff&&s.connect.transfer.enabled&&matches!(method,b"PrepareActiveTransfer"|b"ConfirmActiveTransfer"|b"CancelActiveTransfer"){
  let sender=(!sender.is_null()).then(||CStr::from_ptr(sender).to_str().ok()).flatten();
  manual_connect::transfer::method(s,sender,method,args,inv,data);return
 }
 if is_handoff&&s.connect.notice_enabled&&matches!(method,b"PrepareNoticeRelease"|b"ConfirmNoticeRelease"|b"CancelNoticeRelease"){
  let sender=(!sender.is_null()).then(||CStr::from_ptr(sender).to_str().ok()).flatten();
  manual_connect::handle_notice(s,method,sender,args,inv);return
 }
 if is_handoff&&((s.connect.enabled&&matches!(method,b"PrepareLocalConnect"|b"ConfirmLocalConnect"|b"CancelLocalConnect"))
    ||(s.connect.release_enabled&&matches!(method,b"PrepareLocalRelease"|b"ConfirmLocalRelease"|b"CancelLocalRelease"))){
  let sender=(!sender.is_null()).then(||CStr::from_ptr(sender).to_str().ok()).flatten();
  manual_connect::handle(s,method,sender,args,inv,data);return
 }
 if is_handoff&&s.review.enabled&&matches!(method,b"PrepareProposalReview"|b"ConfirmProposalReview"|b"CancelProposalReview"){
  let sender=(!sender.is_null()).then(||CStr::from_ptr(sender).to_str().ok()).flatten();
  if sender.is_none()||named_owner(s.user,SHELL).as_deref()!=sender{
   g_dbus_method_invocation_return_dbus_error(inv,c("org.freedesktop.DBus.Error.AccessDenied").as_ptr(),c("Current GNOME Shell owner required").as_ptr());return;
  }
  let sender=sender.unwrap();
  if method==b"CancelProposalReview"{
   if s.review.revoke(){emit_handoff(s);}
   g_dbus_method_invocation_return_value(inv,tuple(&[g_variant_new_boolean(1)]));return;
  }
  let get=|i|V::new(g_variant_get_child_value(args,i)).and_then(|v|v.text("s"));
  let expected=get(0);
  let provider=if s.provider_watched{provider_guard::probe(s.user)}else{ProviderState::Unknown};
  if provider!=s.provider{update_provider(s,provider,data,false);}
  let local=s.handoff.local();
  let scope=s.local.binding().filter(|binding|s.handoff.epoch()==Some(binding.epoch)
   &&!s.sleeping&&s.provider==ProviderState::Clear&&s.local.review_ready()
   &&local.idle_view=="quiet-view"&&local.playback=="none"&&local.capture=="none"
   &&local.communication=="unknown"
   &&named_owner(s.bluez,"org.bluez").as_deref()==Some(binding.owner.as_str())
   &&named_owner(s.user,SHELL).as_deref()==Some(sender)).cloned();
  if scope.is_none()&&s.review.revoke(){emit_handoff(s);}
  let scope=scope.filter(|b|expected.as_deref()==Some(b.epoch.to_string().as_str()));
  let answer=if method==b"PrepareProposalReview"{
   let token=scope.and_then(|b|s.review.prepare(sender,b)).unwrap_or_default();
   vtext(&token)
  }else{
   let ok=scope.zip(get(1)).is_some_and(|(b,n)|s.review.confirm(sender,b,&n));
   g_variant_new_boolean(i32::from(ok))
  };
  g_dbus_method_invocation_return_value(inv,tuple(&[answer]));return;
 }
 if is_handoff&&CStr::from_ptr(name).to_bytes()==b"SetLocalObservationEnabled"{
  let sender=(!sender.is_null()).then(||CStr::from_ptr(sender).to_str().ok()).flatten();
  let owner=named_owner(s.user,SHELL);
  if sender.is_none()||owner.as_deref()!=sender {
   g_dbus_method_invocation_return_dbus_error(inv,c("org.freedesktop.DBus.Error.AccessDenied").as_ptr(),c("Current GNOME Shell owner required").as_ptr());return;
  }
  let sender=sender.unwrap();
  s.connect.invalidate_notice();s.connect.invalidate_shortcut();
  if s.review.revoke(){emit_handoff(s);}
  let expected=V::new(g_variant_get_child_value(args,0)).and_then(|v|v.text("s"));
  let value=V::new(g_variant_get_child_value(args,1)).is_some_and(|v|v.ty("b")&&g_variant_get_boolean(v.0)!=0);
  if value{
   let provider=if s.provider_watched{provider_guard::probe(s.user)}else{ProviderState::Unknown};
   if provider!=s.provider{update_provider(s,provider,data,false);}
   if s.provider!=ProviderState::Clear||s.local.cli_restart_required(){
    g_dbus_method_invocation_return_dbus_error(inv,c("org.airpodsnative.Handoff1.Error.ProviderConflict").as_ptr(),c("Passive helper blocked by provider guard").as_ptr());return;
   }
  }
  if value && (expected.as_ref().is_none_or(|v|v.is_empty())
      || s.handoff.epoch().map(|epoch|epoch.to_string())!=expected) {
   g_dbus_method_invocation_return_dbus_error(inv,c("org.airpodsnative.Handoff1.Error.StaleEpoch").as_ptr(),c("Current observation epoch required").as_ptr());return;
  }
  if s.local.ui_owner().is_some_and(|old|old!=sender){s.local.revoke_ui(data);clear_local(s);}

  let eligible=value&&!s.sleeping&&s.local.binding().is_some_and(|binding|s.handoff.epoch()==Some(binding.epoch)
     &&named_owner(s.bluez,"org.bluez").as_deref()==Some(binding.owner.as_str()));
  if named_owner(s.user,SHELL).as_deref()!=Some(sender){
   g_dbus_method_invocation_return_dbus_error(inv,c("org.freedesktop.DBus.Error.AccessDenied").as_ptr(),c("GNOME Shell owner changed").as_ptr());return;
  }
  if value&&!eligible&&s.local.source()!="cli"{s.local.revoke_ui(data);clear_local(s);}
  let enabled=if value&&!eligible&&s.local.source()!="cli"{false}else{s.local.set_ui(value,sender,data)};
  if s.local.source()=="off"{clear_local(s);}
  emit_handoff(s);
  g_dbus_method_invocation_return_value(inv,tuple(&[g_variant_new_boolean(i32::from(enabled))]));return;
 }
 let payload=if is_handoff{vtext(&handoff_json(s))}else{vtext(if s.last.is_empty(){EMPTY}else{&s.last})};
 g_dbus_method_invocation_return_value(inv,tuple(&[payload]));
}
fn handoff_json(s:&State)->String{
 let mut json=s.handoff.json(s.policy.status(),s.phone.status(),s.local.source(),s.local.running(),s.provider,s.local.cli_restart_required());
 if s.connect.return_enabled{
  json.pop();
  json.push_str(&format!(r#","return_shortcut":{{"state":"{}","authority":"local-account-user-operated"}}}}"#,s.connect.shortcut_status()));
 }
 if s.managed.enabled{
  json.pop();json.push_str(&format!(r#","managed_provider":{}}}"#,managed_provider::status(s)));
 }
 if s.hd.enabled{
  json.pop();json.push_str(&format!(r#","hd_trial":{}}}"#,s.hd.status()));
 }
 if s.connect.transfer.handback.enabled{
  json.pop();json.push_str(&format!(r#","returned_playback":{}}}"#,manual_connect::transfer::handback::status(s)));
 }
 if s.connect.transfer.enabled{
  json.pop();
  json.push_str(&format!(r#","active_transfer":{}}}"#,s.connect.transfer.json()));
 }
 if s.connect.notice_enabled{
  json.pop();
  json.push_str(&format!(r#","notice_release":{{"state":"{}","authority":"local-account-only"}}}}"#,s.connect.notice_status()));
 }
 if s.review.linked{
  json.pop();
  let value=if s.phone.review_reported(&s.review){r#"{"verification":"reported-not-verified","scope":"local-review-only"}"#}else{"null"};
  json.push_str(&format!(r#","phone_review_advisory":{value}}}"#));
 }
 if s.readback.enabled{
  json.pop();
  let value=s.readback.json(s.local.binding());
  json.push_str(&format!(r#","provider_readback":{value}}}"#));
 }
 for (kind,enabled,listening) in [
  ("conversation",s.readback.control.any_conversation(),false),
  ("listening",s.readback.control.any_listening(),true),
 ]{
  if enabled{
   json.pop();
   json.push_str(&format!(r#","provider_{kind}_control":{}}}"#,s.readback.control_json(s.local.binding(),listening)));
  }
 }
 if s.readback.ear.enabled{
  json.pop();
  json.push_str(&format!(r#","provider_ear_session":{}}}"#,s.readback.ear_json(s.local.binding())));
 }
 if s.readback.graph{
  json.pop();
  let graph=s.readback.graph_json(s.local.binding());
  json.push_str(&format!(r#","provider_graph_evidence":{graph}}}"#));
 }
 if s.readback.pause.enabled{
  json.pop();
  let pause=s.readback.pause.json();
  json.push_str(&format!(r#","provider_ear_autopause":{pause}}}"#));
 }
 json
}
fn clear_local(s:&mut State){
 s.connect.invalidate_notice();
 s.review.revoke();
 if let Some(epoch)=s.handoff.epoch(){s.policy.playback(epoch,false);}
 s.handoff=s.handoff.with_local(Evidence::UNKNOWN);
}
unsafe extern "C" fn shell_owner_changed(_:P,_:S,_:S,_:S,_:S,args:P,data:P){
 if args.is_null()||CStr::from_ptr(g_variant_get_type_string(args)).to_bytes()!=b"(sss)"{return}
 let old=V::new(g_variant_get_child_value(args,1)).and_then(|v|v.text("s"));
 let s=&mut *data.cast::<State>();
 if s.hd.enabled{hd_trial::revoke(s,true);emit_handoff(s);}
 managed_provider::stop(s);
 let prior_return=s.connect.shortcut_status();
 s.connect.invalidate();
 if s.connect.return_enabled&&prior_return!=s.connect.shortcut_status(){emit_handoff(s);}
 if s.readback.clear(){emit_handoff(s);}
 if s.review.revoke(){emit_handoff(s);}
 if old.as_deref().is_some_and(|old|s.local.ui_owner()==Some(old)){
  s.local.revoke_ui(data);clear_local(s);emit_handoff(s);
 }
}
unsafe fn update_provider(s:&mut State,next:ProviderState,data:P,force_rotate:bool){
 let changed=s.provider!=next;
 s.provider=next;
 s.local.set_guard(next==ProviderState::Clear,data);
 if next!=ProviderState::Clear{clear_local(s);}
 if changed||force_rotate{
  s.connect.invalidate();
  s.readback.clear();
  // Discard previews from either side of a transient conflict, even when
  // an identical BlueZ pair stayed connected the whole time.
  revoke_epoch(s);
  queue_refresh(s,data);
  emit_handoff(s);
 }
}
unsafe extern "C" fn provider_owner_changed(_:P,_:S,_:S,_:S,_:S,args:P,data:P){
 if args.is_null()||CStr::from_ptr(g_variant_get_type_string(args)).to_bytes()!=b"(sss)"{return}
 let get=|i|V::new(g_variant_get_child_value(args,i)).and_then(|v|v.text("s"));
 let (Some(name),Some(old),Some(new))=(get(0),get(1),get(2)) else{return};
 if name!=provider_guard::FOREIGN_NAME||old==new{return}
 let s=&mut *data.cast::<State>();
 hd_trial::provider_edge(s,&old,&new);
 managed_provider::provider_edge(s,&old,&new);
 if provider_guard::unique(&new){
  // Latch an appearance even if it was short-lived and already gone.
  update_provider(s,ProviderState::Present,data,true);
 }else if new.is_empty()&&provider_guard::unique(&old){
  let current=provider_guard::probe(s.user);
  update_provider(s,current,data,true);
 }else{update_provider(s,ProviderState::Unknown,data,true);}
}
static VT:Vtable=Vtable{method:Some(method),get:0,set:0,padding:[0;8]};
unsafe fn emit_handoff(s:&State){
 if !s.user.is_null(){g_dbus_connection_emit_signal(s.user,ptr::null(),c(handoff_status::PATH).as_ptr(),
  c(handoff_status::INTERFACE).as_ptr(),c("StatusChanged").as_ptr(),tuple(&[vtext(&handoff_json(s))]),ptr::null_mut());}
}
unsafe fn local_evidence(s:&mut State,epoch:u64,value:Evidence){
 if s.provider!=ProviderState::Clear||s.handoff.epoch()!=Some(epoch){return}
 let next=s.handoff.with_local(value);
 if next!=s.handoff{
  s.connect.invalidate_release();
  s.review.revoke();
  s.handoff=next;
  s.policy.playback(epoch,value.playback=="airpods");
  emit_handoff(s);
 }
}
unsafe fn publish(s:&mut State,mut next:Snapshot){
 if s.local.binding()!=next.binding.as_ref(){s.connect.transfer.connection_edge();if s.local.binding().is_some(){hd_trial::revoke(s,true);}s.connect.invalidate_release();s.review.revoke();s.readback.clear();}
 if next.handoff.epoch()==s.handoff.epoch(){next.handoff=next.handoff.with_local(s.handoff.local());}
 let data=(s as *mut State).cast();
 s.policy.scope(next.binding.as_ref().map(|binding|(binding.owner.as_str(),binding.epoch)));
 if let Some(epoch)=next.handoff.epoch(){s.policy.playback(epoch,next.handoff.local().playback=="airpods");}
 let back_changed=if s.connect.transfer.handback.enabled{manual_connect::transfer::handback::epoch_update(s,next.binding.as_ref())}else{false};
 let prior_source=s.local.source();
 let prior_running=s.local.running();
 s.local.sync(next.binding,data);
 let observer_changed=s.last!=next.observer;
 let handoff_changed=s.handoff!=next.handoff||prior_source!=s.local.source()||prior_running!=s.local.running();
 s.last=next.observer;
 s.handoff=next.handoff;
 let managed_changed=managed_provider::post_snapshot(s,data);
 if s.user.is_null(){
  if observer_changed{println!("{}",s.last)}
 }else{
  if observer_changed{g_dbus_connection_emit_signal(s.user,ptr::null(),c(PATH).as_ptr(),c(API).as_ptr(),
   c("StatusChanged").as_ptr(),tuple(&[vtext(&s.last)]),ptr::null_mut());}
  if handoff_changed||managed_changed||back_changed{emit_handoff(s);}
 }
}
unsafe fn revoke_epoch(s:&mut State){
 s.output=None;
 s.epoch.observe(None);
 if let Some((body,_))=s.last.rsplit_once(r#","device_information":"#){
  publish(s,Snapshot{observer:format!(r#"{body},"device_information":null,"connected_airpods_epoch":null}}"#),handoff:s.handoff.without_epoch(),binding:None});
 }
}
unsafe extern "C" fn closed(_:P,_:i32,_:P,data:P){
 (&mut *data.cast::<State>()).connect.withdrawn();
 let s=&mut *(data as *mut State);
 hd_trial::revoke(s,true);
 managed_provider::stop(s);
 s.bluez=NONE;
 s.login_awake=None;
 s.login_recovering=false;
 s.output=None;
 s.epoch.observe(None);
 s.cache.clear();
 publish(s,Snapshot::unavailable());
}
unsafe extern "C" fn publish_snapshot(data:P)->i32{
 let s=&mut *(data as *mut State);
 s.idle=false;
 if let Some(next)=s.output.take(){if !s.sleeping{s.login_recovering=false;publish(s,next);}}
 0
}
unsafe extern "C" fn refresh(data:P)->i32{
 let s=&mut *(data as *mut State);s.pending=false;
 if s.expiry!=0{g_source_remove(s.expiry);s.expiry=0;}
 if s.sleeping{return 0}
 let (next,stale)=scan(s.bluez,&mut s.cache,&mut s.epoch,Instant::now()).unwrap_or_else(||{s.cache.clear();s.epoch.observe(None);(Snapshot::unavailable(),false)});
 if stale{if let Some(wait)=s.cache.expiry(Instant::now()){
  let ms=(wait.as_millis()+1).min(u32::MAX as u128) as u32;
  s.expiry=g_timeout_add(ms,expire,data);
 }}
 // Ordinary bus callbacks dispatch before this idle publication. An
 // already queued suspend/resume or source-loss signal clears the snapshot.
 s.output=Some(next);
 if !s.idle{s.idle=true;g_idle_add(publish_snapshot,data);}
 0
}
unsafe extern "C" fn expire(data:P)->i32{
 let s=&mut *(data as *mut State);s.expiry=0;refresh(data)
}
unsafe fn queue_refresh(s:&mut State,data:P){
 if !s.sleeping&&!s.pending{s.pending=true;g_timeout_add(120,refresh,data);}
}
// A reply from a replaced unique owner is never sufficient to wake the
// observer. The initial and final bus name lookups bracket the read.
fn login_preparing(bus:P,owner:&str)->Option<bool>{
 let val=call(bus,owner,LOGIN_PATH,PROPS,"Get",tuple(&[vtext(LOGIN_MANAGER),vtext("PreparingForSleep")]))?;
 if !val.ty("(v)"){return None}
 let wrapped=val.child(0)?;
 let inner=V::new(unsafe{g_variant_get_variant(wrapped.0)})?;
 if !inner.ty("b"){return None}
 Some(unsafe{g_variant_get_boolean(inner.0)!=0})
}
unsafe extern "C" fn login_resume(data:P)->i32{
 let s=&mut *(data as *mut State);
 if let Some(owner)=s.login_awake.take(){
  if s.sleeping&&named_owner(s.bluez,LOGIN).as_deref()==Some(owner.as_str()){
   s.sleeping=false;
   s.login_recovering=true;
   queue_refresh(s,data);
  }
 }
 0
}
unsafe extern "C" fn probe_login(data:P)->i32{
 let s=&mut *(data as *mut State);
 s.login_probe=false;
 if !s.sleeping{return 0}
 let Some(owner)=named_owner(s.bluez,LOGIN) else{return 0};
 if login_preparing(s.bluez,&owner)==Some(false)&&named_owner(s.bluez,LOGIN).as_deref()==Some(owner.as_str()){
  s.login_awake=Some(owner);
  // Let queued PrepareForSleep and NameOwnerChanged invalidate first.
  g_idle_add(login_resume,data);
 }
 0
}
unsafe extern "C" fn login_owner_changed(_:P,_:S,_:S,_:S,_:S,args:P,data:P){
 if args.is_null()||CStr::from_ptr(g_variant_get_type_string(args)).to_bytes()!=b"(sss)"{return}
 let owner=V::new(g_variant_get_child_value(args,2)).and_then(|v|v.text("s"));
 let s=&mut *(data as *mut State);
 s.login_awake=None;
 if s.login_recovering {
  s.login_recovering=false;
  s.connect.invalidate();
  s.sleeping=true;
  s.output=None;
  s.cache.clear();s.epoch.observe(None);
  publish(s,Snapshot::unavailable());
 }
 // This path repairs only an interrupted, known sleep transition. On
 // sessions without login1, there is no new dependency at startup.
 if s.sleeping&&!s.login_probe&&owner.is_some_and(|n|!n.is_empty()){
  s.login_probe=true;
  g_idle_add(probe_login,data);
 }
}
unsafe extern "C" fn prepare_for_sleep(_:P,_:S,_:S,_:S,_:S,args:P,data:P){
 if args.is_null()||CStr::from_ptr(g_variant_get_type_string(args)).to_bytes()!=b"(b)"{return}
 let Some(v)=V::new(g_variant_get_child_value(args,0)).filter(|v|v.ty("b")) else{return};
 let s=&mut *(data as *mut State);
 s.login_awake=None;
 s.login_recovering=false;
 let prior_return=s.connect.shortcut_status();
 s.connect.invalidate();
 hd_trial::revoke(s,true);
 managed_provider::stop(s);
 if s.connect.return_enabled&&prior_return!=s.connect.shortcut_status(){emit_handoff(s);}
 s.sleeping=g_variant_get_boolean(v.0)!=0;
 s.output=None;
 s.cache.clear();s.epoch.observe(None);
 if s.expiry!=0{g_source_remove(s.expiry);s.expiry=0;}
 publish(s,Snapshot::unavailable());
 // A resume always schedules a new snapshot, even if the daemon missed the
 // preceding sleep notification. A queued pre-sleep scan can serve this role.
 queue_refresh(s,data);
}
unsafe extern "C" fn changed(_:P,_:S,path:S,_:S,member:S,args:P,data:P){
 let s=&mut *(data as *mut State);
 if s.sleeping{return}
 let member=CStr::from_ptr(member).to_bytes();
 let prior_return=s.connect.shortcut_status();
 let transfer_busy=s.connect.transfer.busy();
 manual_connect::bluez_edge(&mut s.connect,member,args);
 if s.connect.return_enabled&&prior_return!=s.connect.shortcut_status(){emit_handoff(s);}
 if transfer_busy&&!s.connect.transfer.busy(){emit_handoff(s);}
 let object=(!path.is_null()).then(||CStr::from_ptr(path).to_str().ok()).flatten();
 hd_trial::bluez_edge(s,member,object,args);
 managed_provider::bluez_edge(s,member,object,args);
 provider_readback::bluez_edge(s,member,object,args);
 if member==b"NameOwnerChanged" {s.output=None;s.cache.clear();s.epoch.observe(None);publish(s,Snapshot::unavailable());}
 if member==b"InterfacesRemoved"{
  let p=V::new(g_variant_get_child_value(args,0)).and_then(|v|v.text("o"));
  let i=V::new(g_variant_get_child_value(args,1));
  if let (Some(p),Some(i))=(p,i){
   if (0..i.count()).any(|j|i.child(j).and_then(|v|v.text("s")).is_some_and(|n|n=="org.bluez.Device1"||n=="org.bluez.Adapter1")){
    s.cache.invalidate_path(&p);
    if s.epoch.contains_path(&p){revoke_epoch(s);}
   }
  }
 }
 if member==b"PropertiesChanged"{
  let iface=V::new(g_variant_get_child_value(args,0)).and_then(|v|v.text("s"));
  let path=CStr::from_ptr(path).to_string_lossy();
  let keys=match iface.as_deref(){Some("org.bluez.Device1")=>&["Paired","Adapter","Address"][..],
    Some("org.bluez.Adapter1")=>&["Address"][..],_=>&[][..]};
  if !keys.is_empty(){
   let v=V::new(g_variant_get_child_value(args,1));
   let i=V::new(g_variant_get_child_value(args,2));
   let changed=keys.iter().any(|k|{
    v.as_ref().and_then(|r|r.get(k)).is_some_and(|v| *k!="Paired"||!v.ty("b")||g_variant_get_boolean(v.0)==0)
    || i.as_ref().is_some_and(|r|(0..r.count()).any(|n|r.child(n).and_then(|v|v.text("s")).as_deref()==Some(*k)))
   });
   if changed{s.cache.invalidate_path(&path);}
   let conn_changed=iface.as_deref()==Some("org.bluez.Device1")&&(
    v.as_ref().and_then(|r|r.get("Connected")).is_some_and(|v|!v.ty("b")||g_variant_get_boolean(v.0)==0)||
    i.as_ref().is_some_and(|r|(0..r.count()).any(|n|r.child(n).and_then(|v|v.text("s")).as_deref()==Some("Connected")))
   );
   if (changed||conn_changed)&&s.epoch.contains_path(&path){revoke_epoch(s);}
  }
 }
 queue_refresh(s,data);
}
unsafe extern "C" fn shutdown(data:P)->i32{
 (&mut *data.cast::<State>()).review.revoke();
 let s=&mut *data.cast::<State>();
 s.connect.withdrawn();
 hd_trial::revoke(s,true);
 managed_provider::stop(s);
 s.readback.clear();
 s.local.close(data);
 if !s.local.active(){g_main_loop_quit(s.main_loop);}
 0
}
unsafe extern "C" fn session_closed(_:P,_:i32,_:P,data:P){shutdown(data);}
fn main(){
 let a=env::args().skip(1).collect::<Vec<_>>();
 let mut flags=BTreeSet::new();
 let recognized=a.first().is_some_and(|v|v=="daemon")&&a.iter().skip(1).all(|v|
  matches!(v.as_str(),"--local-observations"|"--local-media-demand"|"--local-idle-view"|"--phone-advisory"|"--proposal-review"|"--phone-review-advisory"|"--local-connect"|"--local-release"|"--notice-release"|"--local-active-transfer"|"--manual-return-resume"|"--return-shortcut"|"--provider-readback"|"--provider-conversation-control"|"--provider-listening-control"|"--provider-dynamic-listening-control"|"--provider-interactive-control"|"--provider-hd-trial"|"--managed-hd-trial-provider"|"--managed-interactive-provider"|"--managed-readback-events-provider"|"--managed-ear-session-provider"|"--lab-provider-ear-session"|"--provider-readback-events"|"--provider-graph-evidence"|"--provider-ear-autopause"|"--lab-provider-ear-resume")&&flags.insert(v.as_str()))
  &&(!flags.contains("--manual-return-resume")||flags.contains("--local-active-transfer")&&flags.contains("--local-connect"))
  &&!(flags.contains("--local-media-demand")&&flags.contains("--local-idle-view"))
  &&(!flags.contains("--managed-interactive-provider")||flags.contains("--provider-interactive-control"))
  &&(!flags.contains("--managed-readback-events-provider")||flags.contains("--provider-readback-events")&&
     !flags.contains("--managed-interactive-provider")&&!flags.contains("--provider-graph-evidence")&&
     !flags.contains("--provider-ear-autopause")&&!flags.contains("--lab-provider-ear-resume")&&!flags.contains("--lab-provider-ear-session"))
  &&(!flags.contains("--managed-ear-session-provider")||flags.contains("--lab-provider-ear-session")&&
     !flags.contains("--managed-readback-events-provider")&&!flags.contains("--managed-interactive-provider")&&
     !flags.contains("--provider-graph-evidence"))
  &&(!flags.contains("--lab-provider-ear-session")||flags.contains("--provider-readback-events")&&!flags.contains("--provider-ear-autopause")&&!flags.contains("--lab-provider-ear-resume"))
  &&(!(flags.contains("--provider-hd-trial")||flags.contains("--managed-hd-trial-provider"))||flags.len()==1)
  &&(!flags.contains("--provider-interactive-control")||flags.contains("--provider-readback")&&!flags.contains("--provider-readback-events")&&!flags.contains("--provider-conversation-control")&&!flags.contains("--provider-listening-control")&&!flags.contains("--provider-dynamic-listening-control"))
  &&(!flags.contains("--provider-dynamic-listening-control")||flags.contains("--provider-readback")&&!flags.contains("--provider-readback-events")&&!flags.contains("--provider-conversation-control")&&!flags.contains("--provider-listening-control"))
  &&(!flags.contains("--provider-listening-control")||flags.contains("--provider-readback")&&!flags.contains("--provider-readback-events")&&!flags.contains("--provider-conversation-control"))
  &&(!flags.contains("--provider-conversation-control")||flags.contains("--provider-readback")&&!flags.contains("--provider-readback-events"))
  &&(!flags.contains("--provider-readback-events")||flags.contains("--provider-readback"))
  &&(!flags.contains("--provider-graph-evidence")||flags.contains("--provider-readback-events"))
  &&(!flags.contains("--lab-provider-ear-resume")||flags.contains("--provider-ear-autopause"))
  &&(!flags.contains("--provider-ear-autopause")||flags.contains("--provider-graph-evidence"))
  &&(!flags.contains("--return-shortcut")||flags.contains("--phone-advisory"))
  &&(!flags.contains("--notice-release")||flags.contains("--phone-advisory")&&flags.contains("--local-idle-view"))
  &&(!flags.contains("--phone-review-advisory")||flags.contains("--phone-advisory")&&flags.contains("--proposal-review"));
 let opt_in=recognized&&flags.contains("--local-observations");
 let media=recognized&&flags.contains("--local-media-demand");
 let idle=recognized&&flags.contains("--local-idle-view");
 let phone=recognized&&flags.contains("--phone-advisory");
 let cmd=match a.as_slice(){[]=>"status",[v]=>v.as_str(),_ if recognized=>"daemon",_=>""};
 match cmd{"--version"=>{println!("airpods-native-core {}",env!("CARGO_PKG_VERSION"));return},"status"|"watch"|"daemon"=>{},_=>{eprintln!("Usage: airpods-native-core [status|watch|daemon [--local-observations] [--local-media-demand|--local-idle-view] [--phone-advisory] [--proposal-review] [--phone-review-advisory] [--local-connect] [--local-release] [--notice-release] [--local-active-transfer] [--manual-return-resume] [--return-shortcut] [--provider-conversation-control|--provider-listening-control|--provider-dynamic-listening-control|--provider-interactive-control] [--provider-hd-trial|--managed-hd-trial-provider] [--managed-interactive-provider|--managed-readback-events-provider|--managed-ear-session-provider] [--provider-readback [--provider-readback-events [--lab-provider-ear-session] [--provider-graph-evidence [--provider-ear-autopause [--lab-provider-ear-resume]]]]]|--version]");std::process::exit(2)}}
 let bluez=unsafe{g_bus_get_sync(1,NONE,ptr::null_mut())};
 if cmd=="status"{if let Some((s,_))=scan(bluez,&mut Cache::default(),&mut Epoch::default(),Instant::now()){println!("{}",s.observer);return}println!("{EMPTY}");std::process::exit(3)}
 let user=if cmd=="daemon"{unsafe{g_bus_get_sync(2,NONE,ptr::null_mut())}}else{NONE};
 let main_loop=unsafe{g_main_loop_new(NONE,0)};
 let mut state=Box::new(State{bluez,user,last:String::new(),handoff:HandoffStatus::UNAVAILABLE,policy:ReadOnlyPolicy::default(),provider:ProviderState::Unknown,provider_watched:false,readback:provider_readback::Readback::default(),managed:managed_provider::Managed::default(),hd:hd_trial::Hd::default(),local:Supervisor::new(opt_in,media,idle),phone:PhoneWatch::default(),review:proposal_review::Review::default(),connect:manual_connect::Control::default(),main_loop,pending:false,sleeping:false,login_probe:false,login_awake:None,login_recovering:false,output:None,idle:false,expiry:0,cache:Cache::default(),epoch:Epoch::default()});
 state.managed.enabled=recognized&&(flags.contains("--managed-hd-trial-provider")||flags.contains("--managed-interactive-provider")||flags.contains("--managed-readback-events-provider")||flags.contains("--managed-ear-session-provider"));
 if recognized&&flags.contains("--managed-readback-events-provider"){state.managed.mode=managed_provider::Mode::Events;}
 if recognized&&flags.contains("--managed-ear-session-provider"){state.managed.mode=managed_provider::Mode::Ear;}
 if recognized&&flags.contains("--managed-hd-trial-provider"){state.managed.mode=managed_provider::Mode::Hd;}
 state.readback.ear.enabled=recognized&&flags.contains("--lab-provider-ear-session");
 state.hd.enabled=recognized&&(flags.contains("--provider-hd-trial")||flags.contains("--managed-hd-trial-provider"));
 state.readback.control.interactive=recognized&&flags.contains("--provider-interactive-control");
 state.readback.control.dynamic=recognized&&flags.contains("--provider-dynamic-listening-control");
 state.readback.control.listening=recognized&&flags.contains("--provider-listening-control");
 state.readback.control.enabled=recognized&&flags.contains("--provider-conversation-control");
 state.readback.enabled=recognized&&flags.contains("--provider-readback");
 state.readback.events=recognized&&flags.contains("--provider-readback-events");
 state.readback.graph=recognized&&flags.contains("--provider-graph-evidence");
 state.readback.pause.resume_enabled=recognized&&flags.contains("--lab-provider-ear-resume");
 state.readback.pause.enabled=recognized&&flags.contains("--provider-ear-autopause");
 state.connect.transfer.enabled=recognized&&flags.contains("--local-active-transfer");
 state.connect.transfer.handback.enabled=recognized&&state.connect.transfer.enabled&&flags.contains("--local-connect")&&flags.contains("--manual-return-resume");
 state.connect.enabled=recognized&&flags.contains("--local-connect");
 state.connect.release_enabled=recognized&&flags.contains("--local-release");
 state.connect.return_enabled=recognized&&flags.contains("--return-shortcut");
 state.connect.notice_enabled=recognized&&flags.contains("--notice-release");
 state.review.enabled=recognized&&flags.contains("--proposal-review");
 state.review.linked=recognized&&flags.contains("--phone-review-advisory");
 let p=(&mut *state as *mut State).cast();
 if cmd=="daemon" {
 let xml=format!(r#"<node><interface name="{API}"><method name="GetStatus"><arg type="s" direction="out"/></method><signal name="StatusChanged"><arg type="s"/></signal></interface><interface name="{}"><method name="GetStatus"><arg type="s" direction="out"/></method><method name="SetLocalObservationEnabled"><arg type="s" direction="in"/><arg type="b" direction="in"/><arg type="b" direction="out"/></method>{}{}{}{}{}{}{}{}{}{}{}{}{}{}{}{}<signal name="StatusChanged"><arg type="s"/></signal></interface></node>"#,handoff_status::INTERFACE,if state.review.enabled{proposal_review::XML}else{""},if state.connect.enabled{manual_connect::XML}else{""},if state.connect.release_enabled{manual_connect::RELEASE_XML}else{""},if state.connect.notice_enabled{manual_connect::NOTICE_XML}else{""},if state.connect.return_enabled{manual_connect::RETURN_XML}else{""},if state.readback.enabled{provider_readback::XML}else{""},if state.readback.events{provider_readback::EVENTS_XML}else{""},if state.readback.pause.enabled{provider_pause::XML}else{""},if state.readback.pause.resume_enabled{provider_pause::RESUME_XML}else{""},if state.readback.control.any_conversation(){provider_readback::CONTROL_XML}else{""},if state.readback.control.any_listening(){provider_readback::LISTENING_XML}else{""},if state.managed.enabled{managed_provider::XML}else{""},if state.readback.ear.enabled{provider_readback::EAR_SESSION_XML}else{""},if state.hd.enabled{hd_trial::XML}else{""},if state.connect.transfer.enabled{manual_connect::transfer::XML}else{""},if state.connect.transfer.handback.enabled{manual_connect::transfer::handback::XML}else{""});
 if user.is_null(){std::process::exit(4)}
 unsafe{
 let info=g_dbus_node_info_new_for_xml(c(&xml).as_ptr(),ptr::null_mut());assert!(!info.is_null());
 let id=g_dbus_connection_register_object(user,c(PATH).as_ptr(),g_dbus_node_info_lookup_interface(info,c(API).as_ptr()),&VT,p,NONE,ptr::null_mut());
 let handoff_id=g_dbus_connection_register_object(user,c(handoff_status::PATH).as_ptr(),g_dbus_node_info_lookup_interface(info,c(handoff_status::INTERFACE).as_ptr()),&VT,p,NONE,ptr::null_mut());g_dbus_node_info_unref(info);
 if id==0||handoff_id==0||!call(user,DBUS,"/org/freedesktop/DBus",DBUS,"RequestName",tuple(&[vtext(API),g_variant_new_uint32(4)])).and_then(|v|v.child(0)).is_some_and(|v|v.ty("u")&&g_variant_get_uint32(v.0)==1){eprintln!("Observer unavailable or already running");std::process::exit(4)}
 }
 }
 if !bluez.is_null(){
 if bluez!=user {
  unsafe{
   g_dbus_connection_set_exit_on_close(bluez,0);
   g_signal_connect_data(bluez,c("closed").as_ptr(),closed,p,NONE,0);
  }
 }
 unsafe {
  g_dbus_connection_signal_subscribe(bluez,c(LOGIN).as_ptr(),c(LOGIN_MANAGER).as_ptr(),
   c("PrepareForSleep").as_ptr(),c(LOGIN_PATH).as_ptr(),ptr::null(),0,prepare_for_sleep,p,NONE);
  g_dbus_connection_signal_subscribe(bluez,c(DBUS).as_ptr(),c(DBUS).as_ptr(),
   c("NameOwnerChanged").as_ptr(),c("/org/freedesktop/DBus").as_ptr(),c(LOGIN).as_ptr(),0,login_owner_changed,p,NONE);
 }
 for (sender,iface,signal,arg) in [("org.bluez",OBJECT,"InterfacesAdded",None),("org.bluez",OBJECT,"InterfacesRemoved",None),("org.bluez",PROPS,"PropertiesChanged",None),(DBUS,DBUS,"NameOwnerChanged",Some(c("org.bluez")))] {
 unsafe{g_dbus_connection_signal_subscribe(bluez,c(sender).as_ptr(),c(iface).as_ptr(),c(signal).as_ptr(),ptr::null(),arg.as_ref().map_or(ptr::null(),|s|s.as_ptr()),0,changed,p,NONE);}
 }
 }
 unsafe{
 if cmd=="daemon"{
  if state.connect.enabled||state.connect.release_enabled||state.connect.notice_enabled||state.connect.return_enabled||state.connect.transfer.enabled{state.connect.armed();}
  g_dbus_connection_signal_subscribe(user,c(DBUS).as_ptr(),c(DBUS).as_ptr(),c("NameOwnerChanged").as_ptr(),c("/org/freedesktop/DBus").as_ptr(),c(SHELL).as_ptr(),0,shell_owner_changed,p,NONE);
  let watch=g_dbus_connection_signal_subscribe(user,c(DBUS).as_ptr(),c(DBUS).as_ptr(),c("NameOwnerChanged").as_ptr(),c(provider_guard::DBUS_PATH).as_ptr(),c(provider_guard::FOREIGN_NAME).as_ptr(),0,provider_owner_changed,p,NONE);
  if watch!=0{state.provider_watched=true;state.provider=provider_guard::probe(user);}
  state.local.set_guard(state.provider==ProviderState::Clear,p);
  managed_provider::watch(&mut state,p);
  g_dbus_connection_set_exit_on_close(user,0);
  g_signal_connect_data(user,c("closed").as_ptr(),session_closed,p,NONE,0);
  for sig in [2,15]{g_unix_signal_add(sig,shutdown,p);}
 }
 if phone{state.phone.arm(p);phone_advisory::refresh(p);}
 if !state.managed.enabled{if state.hd.enabled{state.hd.begin(p);}else{state.readback.begin(p);}}
 refresh(p);g_main_loop_run(main_loop);
 }
}
#[test] fn conservative_transport(){assert_eq!(transport(true,&[]),"unknown");assert_eq!(transport(true,&["idle".into(),"pending".into()]),"pending");assert_eq!(transport(false,&["active".into()]),"unknown");}
#[test] fn component_conflict_and_optional_values(){
 let mut c=Components::new(); let one=Reading{percentage:Some(42),charging:None};
 record_component(&mut c,"left",one);record_component(&mut c,"left",one);
 record_component(&mut c,"right",Reading{percentage:None,charging:Some(true)});
 assert_eq!(component_json(Some(&c),None),r#","battery_components":{"left":{"percentage":42,"charging":null},"right":{"percentage":null,"charging":true}}"#);
 record_component(&mut c,"left",Reading{percentage:Some(43),charging:None});
 record_component(&mut c,"left",one); assert!(!component_json(Some(&c),None).contains("left"));
 assert!(component_json(None,None).is_empty());
}
