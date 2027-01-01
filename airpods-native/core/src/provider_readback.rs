//! Read-only provider bridge. No provider discovery beyond correlation with the
//! existing name guard; an externally supplied unique owner/PID is mandatory.
use crate::{c,emit_handoff, named_owner, provider_guard, proposal_review, tuple,vtext,DBUS,NONE,P,SHELL,State,V,
 ProviderState,g_dbus_connection_call_sync,g_dbus_method_invocation_return_value,g_dbus_method_invocation_return_dbus_error,
 g_variant_new_boolean,g_variant_get_boolean,g_variant_get_byte,g_variant_get_uint32,g_idle_add,g_timeout_add,g_dbus_connection_signal_subscribe};
use crate::local_helper::Binding;
use std::{collections::BTreeSet,ffi::CStr,fs,ptr,sync::{Arc,atomic::{AtomicBool,Ordering}}};
mod control;
mod ear_session;
pub use ear_session::{method as ear_session_method,XML as EAR_SESSION_XML};
pub use control::{dispatch as control_method,XML as CONTROL_XML,LISTENING_XML};
const PATH:&str="/PlasmaPods/LabBinding";
const INTERFACE:&str="io.github.Lucenx9.PlasmaPods.LabBinding1";
const PROPS:&str="org.freedesktop.DBus.Properties";
const DEVICE:&str="org.bluez.Device1";
const ADAPTER:&str="org.bluez.Adapter1";
const TTL:u64=5000;
const INTERACTIVE_SETTINGS_TTL:u64=60_000;
const EVENT_IFACE:&str="io.github.Lucenx9.PlasmaPods.LabReadbackEvents1";
const EVENT_MEMBER:&str="ReadbackChanged";
const EVENT_WINDOW:u64=30_000;
const EVENT_DELAY:u64=100;
const EVENT_INTERVAL:u64=350;
const PAUSE_CHALLENGE:u64=12_000;
const PAUSE_LEASE:u64=12_000;
const UNKNOWN_WEAR:&str=r#"{"left":"unknown","right":"unknown","count":null}"#;
const UNKNOWN_LISTENING:&str=r#"{"allowed":[],"current":"unknown"}"#;
const UNKNOWN_CONVERSATION:&str=r#"{"capability":"unknown","configured":"unknown","activity":"unknown"}"#;
pub const EVENTS_XML:&str=r#"<method name="StopProviderReadbackEvents"><arg type="s" direction="in"/><arg type="b" direction="out"/></method>"#;
pub const XML:&str=r#"<method name="RefreshProviderReadback"><arg type="s" direction="in"/><arg type="b" direction="out"/></method>"#;
#[link(name="libglib-2.0.so.0",kind="dylib",modifiers="+verbatim")]
extern "C"{
 fn g_unix_fd_add(fd:i32,flags:i32,cb:unsafe extern "C" fn(i32,i32,P)->i32,data:P)->u32;
 fn g_variant_get_uint64(v:P)->u64;
}
#[link(name="libgobject-2.0.so.0",kind="dylib",modifiers="+verbatim")]
extern "C"{fn g_object_ref(o:P)->P;fn g_object_unref(o:P);}
#[link(name="libgio-2.0.so.0",kind="dylib",modifiers="+verbatim")]
extern "C"{fn g_dbus_connection_signal_unsubscribe(bus:P,id:u32);}
extern "C"{fn read(fd:i32,buf:*mut u8,len:usize)->isize;}

#[derive(Clone,Eq,PartialEq)]
struct Pin{owner:String,pid:u32,managed:Option<crate::managed_provider::ManagedPin>}
#[derive(Default)]
pub struct Readback{
 pub ear:ear_session::Control,
 pub enabled:bool,pub events:bool,pub graph:bool,pub pause:crate::provider_pause::Pause,pub control:control::Control,pipe:Vec<u8>,pin:Option<Pin>,pending:bool,invalidated:bool,cancel:Option<Arc<AtomicBool>>,
 serial:u64,deadline_id:u32,sample:Option<Sample>,scope:Option<EventScope>,queued_id:u32,last_launch:u64,graph_anchor:Option<(crate::provider_graph::Target,u64)>,
}
struct Sample{binding:Binding,provider_epoch:u64,ca:&'static str,mode:&'static str,modes:Vec<&'static str>,ca_write:bool,ear_capable:bool,serial:u64,regular_until:u64,wear_until:u64,wear_count:Option<u8>,graph:Option<crate::provider_graph::Graph>,listening:String,wear:String,battery:Vec<Battery>,conversation:String}
struct EventScope{owner:Pin,binding:Binding,caller:String,provider_epoch:u64,serial:u64,until:u64,queued:bool,bus:P,sub:u32}
struct Battery{component:String,percent:u8,indicator:String,stamp:u64}
struct Data{epoch:u64,ca:&'static str,mode:&'static str,modes:Vec<&'static str>,ca_write:bool,ear_capable:bool,until:u64,settings_until:u64,wear_count:Option<u8>,listening:String,wear:String,battery:Vec<Battery>,conversation:String}
struct WearData{until:u64,count:Option<u8>,json:String,graph:Option<crate::provider_graph::Graph>}
enum ResultData{Manual(Data),Wear(WearData),Final(WearData)}
#[derive(Clone,Copy)]
enum Query{Manual,Wear(u64),Final{epoch:u64,id:u64,count:u8,until:u64}}
struct Done{state:usize,inv:usize,caller:String,pin:Pin,binding:Binding,query:Query,graph:bool,prior_wear:Option<(u8,u64)>,prior_graph:Option<(crate::provider_graph::Target,u64)>,data:Option<ResultData>}
fn stamp()->Option<u64>{proposal_review::now()}
impl Readback{
 pub(super) fn set_managed_pin(&mut self,managed:Option<crate::managed_provider::ManagedPin>){
  self.pin=managed.map(|p|Pin{owner:p.owner.clone(),pid:p.pid,managed:Some(p)});
 }
 pub unsafe fn begin(&mut self,state:P){
  if !self.enabled{return}
  // Require an inherited anonymous pipe, not a TTY, file, env, username or
  // arbitrary D-Bus setter. Input is consumed once, only on EOF, after startup.
  let ok=fs::read_link("/proc/self/fd/0").ok().is_some_and(|p|p.to_str().is_some_and(|s|s.starts_with("pipe:[")&&s.ends_with(']')));
  if ok{g_unix_fd_add(0,1|8|16|32,input,state);}
 }
 unsafe fn stop_scope(&mut self){
  if self.queued_id!=0{crate::g_source_remove(self.queued_id);self.queued_id=0;}
  if let Some(scope)=self.scope.take(){g_dbus_connection_signal_unsubscribe(scope.bus,scope.sub);}
 }
 pub unsafe fn clear(&mut self)->bool{
  if self.deadline_id!=0{crate::g_source_remove(self.deadline_id);self.deadline_id=0;}
  self.stop_scope();
  let ear_changed=self.ear.clear();
  self.graph_anchor=None;
  self.pause.clear();
  self.control.invalidate();
  if self.pending{self.invalidated=true;}
  if let Some(cancel)=self.cancel.as_ref(){cancel.store(true,Ordering::Release);}
  self.sample.take().is_some()||ear_changed
 }
 unsafe fn schedule(&mut self,state:P){
  if self.deadline_id!=0{crate::g_source_remove(self.deadline_id);self.deadline_id=0;}
  let Some(now)=stamp()else{return};
  let next=self.ear.deadline().into_iter().chain(self.control.deadline()).chain(self.sample.iter().flat_map(|s|[s.regular_until,s.wear_until,s.graph.as_ref().map_or(0,|g|g.until)]))
   .chain(self.scope.iter().map(|s|s.until))
   .chain(self.pause.grant.iter().map(|g|g.until)).chain(self.pause.offer.iter().map(|o|o.until)).filter(|t|*t>now).min();
  if let Some(at)=next{self.deadline_id=g_timeout_add((at-now) as u32,expired,state);}
 }
 pub fn ear_json(&self,binding:Option<&Binding>)->String{
  self.ear.json(self.sample.as_ref().is_some_and(|s|
   Some(&s.binding)==binding&&s.ear_capable&&stamp().is_some_and(|n|n<s.regular_until)))
 }
 pub fn control_json(&self,binding:Option<&Binding>,listening:bool)->String{
  self.control.json(self.sample.as_ref().filter(|s|Some(&s.binding)==binding),self.pin.as_ref(),listening)
 }
 pub fn graph_json(&self,binding:Option<&Binding>)->String{
  let Some((s,now,g))=self.sample.as_ref().zip(stamp()).and_then(|(s,n)|Some((s,n,s.graph.as_ref()?)))
   .filter(|(s,n,g)|Some(&s.binding)==binding&&*n<g.until)else{return "null".into()};
  let wear=if g.count_decreased{"count-decreased"}else{"unknown"};
  format!(r#"{{"epoch":"{}","sample":"{}","expires_in_ms":{},"media":"{}","wear":"{wear}"}}"#,
    s.binding.epoch,s.serial,g.until-now,g.demand.label())
 }
 pub fn json(&self,binding:Option<&Binding>)->String{
  let Some((s,now))=self.sample.as_ref().zip(stamp()).filter(|(s,_)|Some(&s.binding)==binding)
   else{return "null".into()};
  let regular=now<s.regular_until;
  let live_wear=now<s.wear_until;
  let Some(next)=[s.regular_until,s.wear_until].into_iter().filter(|t|*t>now).min()else{return "null".into()};
  let bat=s.battery.iter().filter(|_|regular).filter_map(|x|{
   let age=now.checked_sub(x.stamp)?;
   (age<120_000).then(||format!(r#"{{"component":"{}","percent":{},"indicator":"{}","age_ms":{age}}}"#,x.component,x.percent,x.indicator))
  }).collect::<Vec<_>>().join(",");
  let (listening,conversation)=if regular{(s.listening.as_str(),s.conversation.as_str())}
    else{(UNKNOWN_LISTENING,UNKNOWN_CONVERSATION)};
  let wear=if live_wear{&s.wear}else{UNKNOWN_WEAR};
  format!(r#"{{"epoch":"{}","sample":"{}","expires_in_ms":{},"listening":{listening},"wear":{wear},"battery":[{bat}],"conversation":{conversation}}}"#,
   s.binding.epoch,s.serial,(next-now).min(TTL))
 }
}
unsafe extern "C" fn input(fd:i32,cond:i32,data:P)->i32{
 let s=&mut *data.cast::<State>();
 if cond&(8|32)!=0{return 0}
 let mut bytes=[0u8;161];
 let n=read(fd,bytes.as_mut_ptr(),bytes.len());
 if n<0{return 0}
 if n==0{
  let pin=if s.readback.control.listening{
   let input=std::str::from_utf8(&s.readback.pipe).ok().and_then(|v|v.strip_suffix('\n')).and_then(|v|v.split_once('\n'));
   input.and_then(|(head,line)|{
    let pin=parse_pin(format!("{head}\n").as_bytes())?;
    s.readback.control.install_listening_grant(line)?;Some(pin)
   })
  }else{parse_pin(&s.readback.pipe)};
  s.readback.pipe.fill(0);s.readback.pipe.clear();
  s.readback.pin=pin;
  return 0
 }
 if s.readback.pipe.len()+n as usize>if s.readback.control.listening{160}else{96}{s.readback.pipe.clear();return 0}
 s.readback.pipe.extend_from_slice(&bytes[..n as usize]);
 1
}
fn parse_pin(data:&[u8])->Option<Pin>{
 let (owner,pid)=std::str::from_utf8(data).ok()?.strip_suffix('\n')?.split_once(' ')?;
 if !provider_guard::unique(owner)||owner.len()>35{return None}
 let n=pid.parse::<u32>().ok().filter(|n|*n>0&&n.to_string()==pid)?;
 Some(Pin{owner:owner.into(),pid:n,managed:None})
}
pub unsafe fn bluez_edge(s:&mut State,member:&[u8],path:Option<&str>,args:P){
 if !s.readback.enabled{return}
 let matches=s.local.binding().is_some_and(|b|Some(b.device.as_str())==path||Some(b.adapter.as_str())==path);
 let item=|i|V::new(crate::g_variant_get_child_value(args,i));
 let invalid=if member==b"NameOwnerChanged"{true}
 else if member==b"InterfacesRemoved"{
  item(0).and_then(|v|v.text("o")).is_some_and(|p|s.local.binding().is_some_and(|b|b.device==p||b.adapter==p))
 }else if member==b"PropertiesChanged"&&matches{
  let props=item(1);
  let removed=item(2);
  let touches=|key:&str|props.as_ref().is_some_and(|p|p.get(key).is_some())||
   removed.as_ref().is_some_and(|v|(0..v.count()).any(|i|v.child(i).and_then(|x|x.text("s")).as_deref()==Some(key)));
  ["Connected","Paired","ServicesResolved","Powered","Adapter","Address"].iter().any(|key|touches(key))
 }else{false};
 if invalid&&s.readback.clear(){emit_handoff(s);}
}
pub(crate) fn small_call(bus:P,dest:&str,path:&str,iface:&str,method:&str,args:P)->Option<V>{
 if bus.is_null(){return None}
 V::new(unsafe{g_dbus_connection_call_sync(bus,c(dest).as_ptr(),c(path).as_ptr(),c(iface).as_ptr(),
  c(method).as_ptr(),args,NONE,1,650,NONE,ptr::null_mut())})
}
pub(crate) fn u32v(v:V)->Option<u32>{v.ty("u").then(||unsafe{g_variant_get_uint32(v.0)})}
fn u64v(v:V)->Option<u64>{v.ty("t").then(||unsafe{g_variant_get_uint64(v.0)})}
fn boolv(v:V)->Option<bool>{v.ty("b").then(||unsafe{g_variant_get_boolean(v.0)!=0})}
pub(crate) fn owner(bus:P,name:&str)->Option<String>{
 small_call(bus,DBUS,provider_guard::DBUS_PATH,DBUS,"GetNameOwner",tuple(&[vtext(name)]))?
 .child(0)?.text("s").filter(|n|provider_guard::unique(n))
}
fn pinned(bus:P,pin:&Pin)->bool{
 if let Some(p)=pin.managed.as_ref(){return p.current(bus)}
 if owner(bus,provider_guard::FOREIGN_NAME).as_deref()!=Some(pin.owner.as_str()){return false}
 let pid=small_call(bus,DBUS,provider_guard::DBUS_PATH,DBUS,"GetConnectionUnixProcessID",tuple(&[vtext(&pin.owner)]))
  .and_then(|v|v.child(0)).and_then(u32v);
 // Integration test over nonce TCP (kernel Unix credentials unavailable).
 // This branch is compiled out of all release builds and cannot be enabled by env at runtime.
 #[cfg(debug_assertions)]
 let pid=pid.or_else(||option_env!("AIRPODS_BUILD_TEST_READBACK_TCP_PID")
  .filter(|_|std::env::var("DBUS_SESSION_BUS_ADDRESS").is_ok_and(|a|a.starts_with("nonce-tcp:host=127.0.0.1,")))
  .and_then(|p|p.parse::<u32>().ok()));
 pid==Some(pin.pid)
}
fn bluez_live(bus:P,b:&Binding)->bool{
 if owner(bus,"org.bluez").as_deref()!=Some(b.owner.as_str()){return false}
 let all=|path:&str,iface:&str|small_call(bus,&b.owner,path,PROPS,"GetAll",tuple(&[vtext(iface)]))
  .filter(|v|v.ty("(a{sv})")).and_then(|v|v.child(0));
 let good=all(&b.device,DEVICE).is_some_and(|d|
   d.field("Adapter","o").as_deref()==Some(b.adapter.as_str())&&
   ["Paired","Connected","ServicesResolved"].iter().all(|k|d.get(k).and_then(boolv)==Some(true)))&&
  all(&b.adapter,ADAPTER).is_some_and(|a|a.get("Powered").and_then(boolv)==Some(true));
 good&&owner(bus,"org.bluez").as_deref()==Some(b.owner.as_str())
}
fn same(v:&V,ty:&str,epoch:u64)->Option<()>{
 (v.ty(ty)&&v.child(0).and_then(u64v)==Some(epoch)).then_some(())
}
fn text(v:&V,i:usize,allowed:&[&str])->Option<String>{
 v.child(i)?.text("s").filter(|s|allowed.contains(&s.as_str()))
}
const MODES:&[&str]=&["off","anc","transparency","adaptive","unknown"];
fn binding_epoch(reply:&V)->Option<u64>{
 reply.ty("(bt)").then_some(()).and_then(|()|
  boolv(reply.child(0)?).filter(|v|*v).and_then(|_|u64v(reply.child(1)?)).filter(|e|*e>0))
}
fn wear(w:&V,epoch:u64,at:u64)->Option<WearData>{
 same(w,"(tssyu)",epoch)?;
 let left=text(w,1,&["in-ear","out","unknown"])?;
 let right=text(w,2,&["in-ear","out","unknown"])?;
 let count_node=w.child(3)?;
 let count=unsafe{g_variant_get_byte(count_node.0)};
 let age=u32v(w.child(4)?)? as u64;
 let null_count=count==u8::MAX&&age==u32::MAX as u64&&left=="unknown"&&right=="unknown";
 let ttl=if null_count{TTL}else{
  if count>2||age>=2000||left!=right||left=="in-ear"&&count!=2||left=="out"&&count!=0{return None}
  2000-age
 };
 let count_known=(!null_count).then_some(count);
 let count=if null_count{"null".into()}else{count.to_string()};
 let json=format!(r#"{{"left":"{left}","right":"{right}","count":{count}}}"#);
 Some(WearData{until:at.checked_add(ttl)?,count:count_known,json,graph:None})
}
fn collect_wear(bus:P,bluez:P,pin:&Pin,b:&Binding,caller:&str,epoch:u64,cancel:&AtomicBool,graph:bool,prior:Option<(u8,u64)>)->Option<WearData>{
 let at=stamp()?;
 if !pinned(bus,pin)||owner(bus,SHELL).as_deref()!=Some(caller)||!bluez_live(bluez,b){return None}
 let call=|method|{
  if cancel.load(Ordering::Acquire){return None}
  small_call(bus,&pin.owner,PATH,INTERFACE,method,tuple(&[vtext(&b.device),vtext(&b.adapter)]))
 };
 if binding_epoch(&call("CheckSelectedBinding")?)!=Some(epoch){return None}
 let mut value=wear(&call("CheckSelectedWear")?,epoch,at)?;
 if graph&&value.count.is_some(){
  value.graph=crate::provider_graph::sample(bus,b,value.until,cancel).map(|mut v|{
   v.count_decreased=prior.zip(value.count).is_some_and(|((previous,until),now)|previous>now&&stamp().is_some_and(|t|t<until));
   v
  });
 }
 if binding_epoch(&call("CheckSelectedBinding")?)!=Some(epoch)||!pinned(bus,pin)||
    owner(bus,SHELL).as_deref()!=Some(caller)||!bluez_live(bluez,b)||stamp()?>=value.until{return None}
 Some(value)
}
fn collect(bus:P,bluez:P,pin:&Pin,b:&Binding,caller:&str,cancel:&AtomicBool,control_enabled:bool,listening_control:bool,dynamic:bool,interactive:bool,ear_session:bool)->Option<Data>{
 let at=stamp()?;
 if !pinned(bus,pin)||owner(bus,SHELL).as_deref()!=Some(caller)||!bluez_live(bluez,b){return None}
 let call=|method|{
  if cancel.load(Ordering::Acquire){return None}
  small_call(bus,&pin.owner,PATH,INTERFACE,method,tuple(&[vtext(&b.device),vtext(&b.adapter)]))
 };
 let epoch=binding_epoch(&call("CheckSelectedBinding")?)?;
 let l=call("GetSelectedListeningModes")?;
 same(&l,"(tass)",epoch)?;
 let allowed=l.child(1)?;
 if allowed.count()>4{return None}
 let a=(0..allowed.count()).map(|i|text(&allowed,i,&MODES[..4])).collect::<Option<Vec<_>>>()?;
 if a.iter().collect::<BTreeSet<_>>().len()!=a.len(){return None}
 let current=text(&l,2,MODES)?;
 if a.is_empty()&&current!="unknown"{return None}
 let listing=a.iter().map(|x|format!(r#""{x}""#)).collect::<Vec<_>>().join(",");
 let listening=format!(r#"{{"allowed":[{listing}],"current":"{current}"}}"#);
 let WearData{mut until,count:wear_count,json:wear,..}=wear(&call("CheckSelectedWear")?,epoch,at)?;
 let bdata=call("GetSelectedBattery")?;
 same(&bdata,"(ta(sysu))",epoch)?;
 let rows=bdata.child(1)?;
 if rows.count()>3{return None}
 let mut battery=Vec::new();
 let mut seen=BTreeSet::new();
 for i in 0..rows.count(){
  let r=rows.child(i)?;
  let component=text(&r,0,&["left","right","case"])?;
  if !seen.insert(component.clone()){return None}
  let percent=unsafe{g_variant_get_byte(r.child(1)?.0)};
  let indicator=text(&r,2,&["charging","optimized","no-indicator"])?;
  let age=u32v(r.child(3)?)? as u64;
  if percent>100||age>=120_000{return None}
  let stamp=at.checked_sub(age)?;
  until=until.min(stamp.checked_add(120_000)?);
  battery.push(Battery{component,percent,indicator,stamp});
 }
 let ca=call("GetSelectedConversationAwareness")?;
 same(&ca,"(tsss)",epoch)?;
 let capability=text(&ca,1,&["supported","unknown"])?;
 let configured=text(&ca,2,&["on","off","unknown"])?;
 if text(&ca,3,&["unknown"])?!="unknown"||capability=="unknown"&&configured!="unknown"{return None}
 let ca=if capability=="supported"{match configured.as_str(){"on"=>"on","off"=>"off",_=>""}}else{""};
 let mode=control::mode(&current).unwrap_or("unknown");
 let modes=a.iter().filter_map(|m|control::mode(m)).collect();
 // Combined provider must actually export both distinct audited interfaces.
 let ca_write=if interactive{
  (!ca.is_empty()||mode!="unknown")&&control::supports(bus,pin,false,false)&&control::supports(bus,pin,true,true)
 }else{
  (control_enabled&&!ca.is_empty()||listening_control&&mode!="unknown")&&control::supports(bus,pin,listening_control,dynamic)
 };
 let ear_capable=ear_session&&ear_session::available(bus,bluez,pin,b,caller,epoch);
 let conversation=format!(r#"{{"capability":"{capability}","configured":"{configured}","activity":"unknown"}}"#);
 if binding_epoch(&call("CheckSelectedBinding")?)!=Some(epoch)||!pinned(bus,pin)||
   owner(bus,SHELL).as_deref()!=Some(caller)||!bluez_live(bluez,b)||stamp()?>=until{return None}
 let settings_until=if interactive&&ca_write{at.checked_add(INTERACTIVE_SETTINGS_TTL)?}else{until};
 Some(Data{epoch,ca,mode,modes,ca_write,ear_capable,until,settings_until,wear_count,listening,wear,battery,conversation})
}
fn reply(inv:P,ok:bool){
 unsafe{g_dbus_method_invocation_return_value(inv,tuple(&[g_variant_new_boolean(i32::from(ok))]));}
}
pub unsafe fn refresh(s:&mut State,caller:Option<&str>,args:P,inv:P,state:P){
 if caller.is_none()||named_owner(s.user,SHELL).as_deref()!=caller{
  g_dbus_method_invocation_return_dbus_error(inv,c("org.freedesktop.DBus.Error.AccessDenied").as_ptr(),
    c("Current GNOME Shell owner required").as_ptr());return
 }
 let caller=caller.unwrap();
 if s.readback.pending||s.readback.control.active()||s.readback.ear.active(){reply(inv,false);return}
 if s.readback.clear(){emit_handoff(s);}
 let epoch=V::new(crate::g_variant_get_child_value(args,0)).and_then(|v|v.text("s"));
 let Some((pin,binding))=s.readback.pin.clone().zip(s.local.binding().cloned()).filter(|(_,b)|
  !s.sleeping&&s.provider==ProviderState::Present&&s.provider_watched&&s.handoff.epoch()==Some(b.epoch)&&
  epoch.as_deref()==Some(b.epoch.to_string().as_str())&&!s.bluez.is_null())
  else{reply(inv,false);return};
 start(s,Done{state:state as usize,inv:inv as usize,caller:caller.into(),pin,binding,query:Query::Manual,graph:false,prior_wear:None,prior_graph:None,data:None});
}
pub(super) unsafe fn refresh_interactive(s:&mut State,caller:&str,state:P){
 let r=&s.readback;
 if !r.control.interactive||r.pending||r.control.active()||r.control.deadline().is_some()||
  r.ear.active()||s.sleeping||s.bluez.is_null()||s.provider!=ProviderState::Present||!s.provider_watched{return}
 let Some((pin,binding))=r.pin.clone().zip(s.local.binding().cloned()).filter(|(pin,b)|
  s.handoff.epoch()==Some(b.epoch)&&pin.managed.is_some())
  else{return};
 start(s,Done{state:state as usize,inv:0,caller:caller.into(),pin,binding,query:Query::Manual,
  graph:false,prior_wear:None,prior_graph:None,data:None});
}
unsafe fn start(s:&mut State,done:Done){
 let inv=done.inv;
 let control_enabled=s.readback.control.enabled;
 let listening_control=s.readback.control.any_listening();
 let dynamic=s.readback.control.dynamic;
 let interactive=s.readback.control.interactive;
 let ear_session=s.readback.ear.enabled;
 let (user,bluez)=(g_object_ref(s.user) as usize,g_object_ref(s.bluez) as usize);
 s.readback.pending=true;
 s.readback.invalidated=false;
 let cancel=Arc::new(AtomicBool::new(false));
 s.readback.cancel=Some(cancel.clone());
 let thread=std::thread::Builder::new().spawn(move||{
   let mut done=done;
   done.data=match done.query{
    Query::Manual=>collect(user as P,bluez as P,&done.pin,&done.binding,&done.caller,&cancel,control_enabled,listening_control,dynamic,interactive,ear_session).map(ResultData::Manual),
    Query::Wear(epoch)=>collect_wear(user as P,bluez as P,&done.pin,&done.binding,&done.caller,epoch,&cancel,done.graph,done.prior_wear).map(ResultData::Wear),
    Query::Final{epoch,count,until,..}=>collect_wear(user as P,bluez as P,&done.pin,&done.binding,&done.caller,epoch,&cancel,true,None)
      .filter(|d|d.count==Some(count)&&stamp().is_some_and(|n|n<until)&&
        d.graph.as_ref().and_then(|g|g.target.as_ref())==done.prior_graph.as_ref().map(|(t,_)|t)&&
        d.graph.as_ref().and_then(|g|g.target.as_ref()).is_some_and(|t|crate::provider_pause::player_fresh(user as P,t)))
      .map(ResultData::Final),

   };
   g_object_unref(user as P);g_object_unref(bluez as P);
   g_idle_add(finished,Box::into_raw(Box::new(done)).cast());
 });
 if thread.is_err(){
  s.readback.pending=false;s.readback.cancel=None;g_object_unref(user as P);g_object_unref(bluez as P);
  if inv!=0{reply(inv as P,false);}else{
   s.readback.pause.disarm();s.readback.pause.outcome=Some("refused");
   emit_handoff(s);
  }
 }
}
unsafe fn arm(s:&mut State,caller:String,pin:Pin,binding:Binding,provider_epoch:u64,state:P){
 let Some(until)=stamp().and_then(|n|n.checked_add(EVENT_WINDOW))else{return};
 let sub=g_dbus_connection_signal_subscribe(s.user,c(&pin.owner).as_ptr(),c(EVENT_IFACE).as_ptr(),
  c(EVENT_MEMBER).as_ptr(),c(PATH).as_ptr(),ptr::null(),0,signal,state,NONE);
 if sub!=0{
  s.readback.scope=Some(EventScope{owner:pin,binding,caller,provider_epoch,serial:0,until,queued:false,bus:s.user,sub});
 }
}
pub unsafe fn pause_method(s:&mut State,caller:Option<&str>,method:&[u8],args:P,inv:P){
 use crate::provider_pause::{Challenge,Pause};
 if caller.is_none()||owner(s.user,SHELL).as_deref()!=caller{
  g_dbus_method_invocation_return_dbus_error(inv,c("org.freedesktop.DBus.Error.AccessDenied").as_ptr(),
   c("Current GNOME Shell owner required").as_ptr());return
 }
 let caller=caller.unwrap();
 let text=|i|V::new(crate::g_variant_get_child_value(args,i)).and_then(|v|v.text("s"));
 let expected=text(0);
 let matching=s.handoff.epoch().is_some_and(|e|expected.as_deref()==Some(e.to_string().as_str()));
 let may_resume=matches!(method,b"PrepareWearPauseAndResume"|b"ConfirmWearPauseAndResume"|b"StopWearPauseAndResume");
 if matches!(method,b"StopWearAutoPause"|b"StopWearPauseAndResume"){
  if matching{
   if s.readback.pause.grant.as_ref().is_some_and(|g|g.checking){
    if let Some(cancel)=s.readback.cancel.as_ref(){cancel.store(true,Ordering::Release);}
   }
   s.readback.pause.clear();emit_handoff(s);
  }
  reply(inv,matching);return
 }
 let scope=s.readback.scope.as_ref().zip(stamp()).filter(|(a,n)|matching&&*n<a.until&&a.caller==caller&&
  s.local.binding()==Some(&a.binding)&&!s.sleeping&&s.provider==ProviderState::Present&&
  !s.readback.pause.wire_inflight&&pinned(s.user,&a.owner));
 if matches!(method,b"PrepareWearAutoPause"|b"PrepareWearPauseAndResume"){
  let offer=scope.and_then(|(a,n)|Some(Challenge{caller:caller.into(),epoch:a.binding.epoch,
   provider_epoch:a.provider_epoch,until:n.checked_add(PAUSE_CHALLENGE)?.min(a.until),ticket:proposal_review::ticket()?,may_resume}));
  s.readback.pause.clear();
  let ticket=offer.as_ref().map(|a|a.ticket.as_str()).unwrap_or("").to_owned();
  s.readback.pause.offer=offer;
  let state=(s as *mut State).cast();
  s.readback.schedule(state);emit_handoff(s);
  g_dbus_method_invocation_return_value(inv,tuple(&[vtext(&ticket)]));return
 }
 let accepted=scope.and_then(|(a,n)|{
  let token=text(1)?;
  let o=s.readback.pause.offer.take()?;
  if o.caller!=caller||o.epoch!=a.binding.epoch||o.provider_epoch!=a.provider_epoch||o.ticket!=token||o.may_resume!=may_resume||n>=o.until{return None}
  let id=s.readback.pause.serial.checked_add(1)?;
  let until=n.checked_add(PAUSE_LEASE)?.min(a.until);
  Some((id,Pause::grant(id,o,until)))
 });
 if let Some((id,grant))=accepted{
  s.readback.pause.disarm();
  s.readback.pause.serial=id;
  s.readback.pause.grant=Some(grant);
  // No sample captured before the user's new grant may anchor its graph proof.
  s.readback.graph_anchor=None;
  s.readback.pause.outcome=None;
  let state=(s as *mut State).cast();
  s.readback.schedule(state);emit_handoff(s);reply(inv,true);
 }else{reply(inv,false);}
}

pub unsafe fn stop(s:&mut State,caller:Option<&str>,args:P,inv:P){
 if caller.is_none()||owner(s.user,SHELL).as_deref()!=caller{
  g_dbus_method_invocation_return_dbus_error(inv,c("org.freedesktop.DBus.Error.AccessDenied").as_ptr(),
   c("Current GNOME Shell owner required").as_ptr());return
 }
 let epoch=V::new(crate::g_variant_get_child_value(args,0)).and_then(|v|v.text("s"));
 let valid=s.handoff.epoch().is_some_and(|e|epoch.as_deref()==Some(e.to_string().as_str()));
 if valid&&!s.readback.ear.protect_scope()&&s.readback.clear(){emit_handoff(s);}
 reply(inv,valid);
}
unsafe extern "C" fn signal(_:P,sender:crate::S,_:crate::S,_:crate::S,_:crate::S,args:P,state:P){
 let s=&mut *state.cast::<State>();
 let Some(scope)=s.readback.scope.as_mut()else{return};
 if sender.is_null()||CStr::from_ptr(sender).to_bytes()!=scope.owner.owner.as_bytes(){return}
 let Some(a)=V::new(args).map(std::mem::ManuallyDrop::new).filter(|v|v.ty("(tst)"))else{return};
 let (Some(epoch),Some(kind),Some(serial))=(a.child(0).and_then(u64v),a.child(1).and_then(|v|v.text("s")),a.child(2).and_then(u64v))
  else{return};
 if !stamp().is_some_and(|n|n<scope.until)||epoch==0||kind!="wear"||serial==0{return}
 if epoch>scope.provider_epoch{
  // Same unique publisher reports a new connection epoch. Do not consume
  // any value or auto-admit the new scope; require another explicit Refresh.
  if s.readback.clear(){emit_handoff(s);}
  return
 }
 if epoch!=scope.provider_epoch||serial<=scope.serial{return}
 scope.serial=serial;
 if s.readback.ear.active(){ear_session::hint(s,state);return}
 let scope=s.readback.scope.as_mut().unwrap();
 scope.queued=true;
 if s.readback.pause.grant.as_ref().is_some_and(|g|g.checking||g.resume_pending){
  s.readback.pause.disarm();s.readback.pause.outcome=Some("refused");
  emit_handoff(s);
 }
 let had_graph=s.readback.sample.as_mut().is_some_and(|sample|sample.graph.take().is_some());
 if had_graph{emit_handoff(s);}
 kick(s,state);
}
unsafe fn kick(s:&mut State,state:P){
 let r=&mut s.readback;
 if r.queued_id!=0||r.pending||!r.scope.as_ref().is_some_and(|scope|scope.queued){return}
 let Some(now)=stamp()else{return};
 let wait=EVENT_DELAY.max(r.last_launch.saturating_add(EVENT_INTERVAL).saturating_sub(now));
 r.queued_id=g_timeout_add(wait as u32,dispatch_event,state);
}
unsafe extern "C" fn dispatch_event(state:P)->i32{
 let s=&mut *state.cast::<State>();
 let r=&mut s.readback;
 r.queued_id=0;
 if r.pending{return 0}
 let Some(now)=stamp()else{return 0};
 let Some(scope)=r.scope.as_mut().filter(|scope|scope.queued&&now<scope.until&&!s.sleeping&&
   s.provider==ProviderState::Present&&s.local.binding()==Some(&scope.binding)&&
   s.handoff.epoch()==Some(scope.binding.epoch)&&r.pin.as_ref()==Some(&scope.owner)&&!s.bluez.is_null())else{return 0};
 scope.queued=false;
 let done=Done{state:state as usize,inv:0,caller:scope.caller.clone(),pin:scope.owner.clone(),binding:scope.binding.clone(),
    query:Query::Wear(scope.provider_epoch),graph:r.graph,
    prior_wear:r.sample.as_ref().filter(|v|v.binding==scope.binding&&now<v.wear_until)
      .and_then(|v|Some((v.wear_count?,v.wear_until))),
    prior_graph:r.graph_anchor.as_ref().filter(|(_,until)|now<*until).cloned(),data:None};
 r.last_launch=now;
 start(s,done);
 0
}
unsafe extern "C" fn finished(data:P)->i32{
 let mut done=Box::from_raw(data.cast::<Done>());
 let s=&mut *(done.state as *mut State);
 let r=&mut s.readback;
 r.pending=false;
 r.cancel=None;
 let valid=!r.invalidated&&r.pin.as_ref()==Some(&done.pin)&&s.provider==ProviderState::Present&&!s.sleeping&&
  s.local.binding()==Some(&done.binding)&&s.handoff.epoch()==Some(done.binding.epoch)&&
  owner(s.user,SHELL).as_deref()==Some(done.caller.as_str())&&pinned(s.user,&done.pin)&&
  owner(s.bluez,"org.bluez").as_deref()==Some(done.binding.owner.as_str());
 let item=done.data.take().filter(|_|valid);
 let mut ok=false;
 let mut evaluate=false;
 let mut final_value=None;
 if let Some(serial)=r.serial.checked_add(1){
  match item{
   Some(ResultData::Manual(d)) if stamp().is_some_and(|n|n<d.until)=>{
    r.serial=serial;
    let epoch=d.epoch;
    r.control.observe(&done.binding,epoch);
    r.sample=Some(Sample{binding:done.binding.clone(),provider_epoch:epoch,ca:d.ca,mode:d.mode,modes:d.modes,ca_write:d.ca_write,ear_capable:d.ear_capable,serial,regular_until:d.settings_until,wear_until:d.until,wear_count:d.wear_count,graph:None,
     listening:d.listening,wear:d.wear,battery:d.battery,conversation:d.conversation});
    if r.events{arm(s,done.caller.clone(),done.pin.clone(),done.binding.clone(),epoch,done.state as P);}
    ok=true;
   }
   Some(ResultData::Wear(d)) if matches!(done.query,Query::Wear(e) if
    r.scope.as_ref().is_some_and(|a|a.provider_epoch==e&&stamp().is_some_and(|n|n<d.until&&n<a.until)))=>{
    r.serial=serial;
    let sample=r.sample.get_or_insert_with(||Sample{binding:done.binding.clone(),provider_epoch:0,ca:"",mode:"unknown",modes:Vec::new(),ca_write:false,ear_capable:false,serial,regular_until:0,wear_until:0,wear_count:None,graph:None,
     listening:UNKNOWN_LISTENING.into(),wear:UNKNOWN_WEAR.into(),battery:Vec::new(),conversation:UNKNOWN_CONVERSATION.into()});
    sample.serial=serial;
    sample.wear_until=d.until.min(r.scope.as_ref().unwrap().until);
    sample.wear=d.json;
    sample.wear_count=d.count;
    sample.graph=d.graph.and_then(|mut g|{
     g.until=g.until.min(sample.wear_until);
     if !stamp().is_some_and(|n|n<g.until){return None}
     g.same_target=done.prior_graph.as_ref().is_some_and(|(target,until)|
       g.target.as_ref()==Some(target)&&stamp().is_some_and(|n|n<*until));
     Some(g)
    });
    r.graph_anchor=sample.graph.as_mut().and_then(|g|Some((g.target.take()?,g.until)));
    evaluate=true;
    ok=true;
   }
   Some(ResultData::Final(d))=>{final_value=Some(d);ok=true;}
   _=>{}
  }
 }
 if let Query::Final{epoch,id,count,until}=done.query{
  let eligible=final_value.and_then(|d|{
   let g=d.graph?;
   let target=g.target?;
   let fresh=stamp()?;
   let horizon=until.min(g.until).min(d.until).min(fresh.checked_add(300)?);
   let active=s.readback.pause.grant.as_ref()?;
   (fresh<horizon&&active.id==id&&active.checking&&active.provider_epoch==epoch&&active.target.as_ref()==Some(&target))
     .then_some(PauseSend{state:done.state,id,epoch,count,until:horizon,target,
      binding:done.binding.clone(),pin:done.pin.clone(),caller:done.caller.clone()})
  });
  if let Some(attempt)=eligible{g_idle_add(pause_dispatch,Box::into_raw(Box::new(attempt)).cast());}
  else{refuse_pause(s,id);}
  return 0
 }
 if ok{
  s.readback.schedule(done.state as P);
  emit_handoff(s);
 }else if matches!(done.query,Query::Wear(_))&&s.readback.clear(){emit_handoff(s);}
 if done.inv!=0{reply(done.inv as P,ok);}
 if evaluate&&consider_resume(s,&done){return 0}
 if evaluate&&consider_pause(s,&done){return 0}
 if ok{kick(s,done.state as P);}
 0
}
unsafe extern "C" fn expired(data:P)->i32{
 let s=&mut *data.cast::<State>();
 let r=&mut s.readback;
 r.deadline_id=0;
 let Some(now)=stamp()else{if r.clear(){emit_handoff(s);}return 0};
 if r.scope.as_ref().is_some_and(|scope|now>=scope.until){
  // A bounded user session does not extend from hints. Clear all presentation.
  if r.clear(){emit_handoff(s);}
  return 0
 }
 if ear_session::expired(s,data,now){return 0}
 let r=&mut s.readback;
 r.control.expire(now);
 if r.pause.offer.as_ref().is_some_and(|o|now>=o.until){r.pause.offer=None;}
 if r.pause.grant.as_ref().is_some_and(|g|now>=g.until){r.pause.disarm();r.pause.outcome=Some("refused");}
 if let Some(sample)=r.sample.as_mut(){
  if now>=sample.regular_until&&now>=sample.wear_until{r.sample=None;}
  else if let Some(serial)=r.serial.checked_add(1){
   // Publish exact sanitized partial expiry without extending any old item.
   if now>=sample.regular_until{sample.regular_until=0;}
   if now>=sample.wear_until{sample.wear_until=0;sample.wear_count=None;}
   if sample.graph.as_ref().is_some_and(|g|now>=g.until){sample.graph=None;}
   sample.serial=serial;
   r.serial=serial;
  }
 }
 r.schedule(data);
 emit_handoff(s);
 0
}

fn pause_matches(s:&State,id:u64,epoch:u64,binding:&Binding,pin:&Pin,caller:&str,until:u64)->bool{
 s.readback.pause.grant.as_ref().is_some_and(|g|g.id==id&&g.checking&&g.epoch==binding.epoch&&g.provider_epoch==epoch&&
    g.caller==caller&&stamp().is_some_and(|n|n<until&&n<g.until))&&
  s.readback.scope.as_ref().is_some_and(|a|&a.owner==pin&&&a.binding==binding&&a.caller==caller&&a.provider_epoch==epoch&&
    stamp().is_some_and(|n|n<a.until))&&s.provider==ProviderState::Present&&!s.sleeping&&
  s.local.binding()==Some(binding)&&s.handoff.epoch()==Some(binding.epoch)
}
unsafe fn refuse_pause(s:&mut State,id:u64){
 if s.readback.pause.grant.as_ref().is_some_and(|g|g.id==id){
  s.readback.pause.disarm();s.readback.pause.outcome=Some("refused");emit_handoff(s);
 }
}
unsafe fn consider_pause(s:&mut State,event:&Done)->bool{
 let r=&mut s.readback;
 let Some(g)=r.pause.grant.as_ref()else{return false};
 if g.resume.is_some(){return false}
 let (id,scope_until,expected)=(g.id,g.until,g.provider_epoch);
 if !matches!(event.query,Query::Wear(e) if e==expected)||!stamp().is_some_and(|n|n<scope_until)||g.checking{
  return false
 }
 let candidate=r.sample.as_ref().and_then(|v|Some((v.graph.as_ref()?,v.wear_count?,v.wear_until)))
  .zip(r.graph_anchor.as_ref()).and_then(|((graph,count,wear_until),(target,target_until))|
   (graph.demand==crate::local_helper::MediaDemand::Observed)
   .then_some((target.clone(),count,wear_until.min(*target_until),graph.count_decreased&&graph.same_target)));
 let Some((target,count,current,matched))=candidate else{refuse_pause(s,id);return false};
 if !r.pause.anchor(s.user,target.clone(),event.state as P){refuse_pause(s,id);return false}
 if !matched{return false}
 let Some((_,past_wear))=event.prior_wear else{refuse_pause(s,id);return false};
 let Some((_,past_target))=event.prior_graph.as_ref()else{refuse_pause(s,id);return false};
 let until=scope_until.min(current).min(past_wear).min(*past_target);
 if !stamp().is_some_and(|n|n<until){refuse_pause(s,id);return false}
 r.pause.grant.as_mut().unwrap().checking=true;
 emit_handoff(s);
 start(s,Done{state:event.state,inv:0,caller:event.caller.clone(),pin:event.pin.clone(),binding:event.binding.clone(),
  query:Query::Final{epoch:expected,id,count,until},graph:true,prior_wear:None,prior_graph:Some((target,until)),data:None});
 true
}
struct PauseSend{state:usize,id:u64,epoch:u64,count:u8,until:u64,target:crate::provider_graph::Target,binding:Binding,pin:Pin,caller:String}
unsafe extern "C" fn pause_dispatch(data:P)->i32{
 let attempt=Box::from_raw(data.cast::<PauseSend>());
 let s=&mut *(attempt.state as *mut State);
 let matching=|s:&State|pause_matches(s,attempt.id,attempt.epoch,&attempt.binding,&attempt.pin,&attempt.caller,attempt.until);
 let ok=attempt.count<=2&&matching(s)&&pinned(s.user,&attempt.pin)&&owner(s.user,SHELL).as_deref()==Some(attempt.caller.as_str())&&
  owner(s.bluez,"org.bluez").as_deref()==Some(attempt.binding.owner.as_str())&&
  crate::provider_pause::player_fresh(s.user,&attempt.target)&&matching(s);
 if !ok{refuse_pause(s,attempt.id);return 0}
 // Consume before send. This final synchronous recheck is not atomic with
 // MPRIS dispatch; queued identity/status changes may still race.
 let resume=s.readback.pause.grant.as_ref().filter(|g|g.may_resume).map(|g|g.until);
 if let Some(until)=resume {
  let Some(evidence)=crate::resume_evidence::AcceptedPause::capture(s.user,&attempt.target,until)else{
    refuse_pause(s,attempt.id);return 0
  };
  if !matching(s){refuse_pause(s,attempt.id);return 0}
  let g=s.readback.pause.grant.as_mut().unwrap();
  g.resume=Some(evidence);g.resume_count=Some(attempt.count);g.checking=false;
 }else{s.readback.pause.disarm();}
 s.readback.pause.wire_inflight=true;
 s.readback.pause.outcome=Some("checking");
 let dst=attempt.target.clone();
 crate::provider_pause::send(s.user,&dst,Box::into_raw(attempt).cast());
 0
}
pub unsafe fn pause_ack(accepted:bool,data:P){
 let attempt=Box::from_raw(data.cast::<PauseSend>());
 let s=&mut *(attempt.state as *mut State);
 s.readback.pause.wire_inflight=false;
 if s.readback.pause.serial==attempt.id&&s.readback.pause.outcome==Some("checking"){
  let stable=accepted&&s.readback.scope.as_ref().is_some_and(|a|a.owner==attempt.pin&&a.binding==attempt.binding&&
    a.provider_epoch==attempt.epoch&&a.caller==attempt.caller)&&pinned(s.user,&attempt.pin)&&
    owner(s.user,SHELL).as_deref()==Some(attempt.caller.as_str())&&
    owner(s.user,&attempt.target.name()).as_deref()==Some(attempt.target.unique());
  s.readback.pause.outcome=Some(if stable{"pause-accepted-unverified"}else{"uncertain"});
  if let Some(e)=s.readback.pause.grant.as_mut().filter(|g|g.id==attempt.id).and_then(|g|g.resume.as_mut()){
   use crate::resume_evidence::PauseEdge;
   match e.acknowledge(stamp().unwrap_or(u64::MAX),stable){
    PauseEdge::Candidate=>resume_baseline(s,attempt.state as P),
    PauseEdge::Revoked=>s.readback.pause.disarm(),
    PauseEdge::Waiting=>{}
   }
  }
  emit_handoff(s);
 }
}

struct ResumeRead{
 state:usize,id:u64,epoch:u64,serial:u64,count:u8,until:u64,baseline:bool,
 target:crate::provider_graph::Target,binding:Binding,pin:Pin,caller:String,graph_until:Option<u64>,
}
fn resume_match(s:&State,a:&ResumeRead)->bool{
 s.readback.pause.grant.as_ref().is_some_and(|g|g.id==a.id&&g.resume_pending&&g.resume.is_some()&&
   g.provider_epoch==a.epoch&&g.epoch==a.binding.epoch&&g.target.as_ref()==Some(&a.target)&&
   g.baseline!=a.baseline&&stamp().is_some_and(|n|n<g.until&&n<a.until))&&
 s.readback.scope.as_ref().is_some_and(|q|q.provider_epoch==a.epoch&&q.serial==a.serial&&q.owner==a.pin&&
   q.binding==a.binding&&q.caller==a.caller&&stamp().is_some_and(|n|n<q.until))&&
 !s.sleeping&&s.provider==ProviderState::Present&&s.handoff.epoch()==Some(a.binding.epoch)&&
 s.local.binding()==Some(&a.binding)
}
pub(super) unsafe fn resume_baseline(s:&mut State,state:P){
 let Some((count,until))=s.readback.pause.grant.as_ref().zip(s.readback.sample.as_ref())
  .and_then(|(g,sample)| (g.resume_count==sample.wear_count).then_some((g.resume_count?,sample.wear_until)))
 else{if let Some(g)=s.readback.pause.grant.as_ref(){refuse_pause(s,g.id);}return};
 resume_read(s,state,count,until,true);
}
unsafe fn consider_resume(s:&mut State,event:&Done)->bool{
 let Some((prior,actual,until))=s.readback.pause.grant.as_ref().filter(|g|g.baseline&&!g.resume_pending&&g.resume.is_some())
  .zip(s.readback.sample.as_ref()).and_then(|(g,sample)|Some((g.resume_count?,sample.wear_count?,sample.wear_until)))else{return false};
 let Some((previous,previous_until))=event.prior_wear else{
  if let Some(g)=s.readback.pause.grant.as_ref(){refuse_pause(s,g.id);}
  return false;
 };
 if prior==previous&&actual>previous&&stamp().is_some_and(|n|n<previous_until){
  resume_read(s,event.state as P,actual,until.min(previous_until),false);
  return true;
 }
 if actual!=previous||prior!=previous {
  if let Some(g)=s.readback.pause.grant.as_ref(){refuse_pause(s,g.id);}
 }
 false
}
unsafe fn resume_read(s:&mut State,state:P,count:u8,wear_until:u64,baseline:bool){
 let Some(g)=s.readback.pause.grant.as_ref()else{return};
 let id=g.id;
 let task=(||{
  if g.resume_pending||g.resume.is_none()||g.baseline==baseline||count>2{return None}
  let scope=s.readback.scope.as_ref()?;
  if scope.provider_epoch!=g.provider_epoch||scope.binding.epoch!=g.epoch{return None}
  let target=g.target.clone()?;
  let until=wear_until.min(g.until).min(scope.until);
  if stamp()?>=until{return None}
  Some(ResumeRead{state:state as usize,id,epoch:scope.provider_epoch,serial:scope.serial,until,count,baseline,target,
   binding:scope.binding.clone(),pin:scope.owner.clone(),caller:scope.caller.clone(),graph_until:None})
 })();
 let Some(mut task)=task else{refuse_pause(s,id);return};
 s.readback.pause.grant.as_mut().unwrap().resume_pending=true;
 let (bus,bluez)=(g_object_ref(s.user) as usize,g_object_ref(s.bluez) as usize);
 let result=std::thread::Builder::new().spawn(move ||{
  let u=bus as P;let z=bluez as P;
  let cancel=AtomicBool::new(false);
  task.graph_until=collect_wear(u,z,&task.pin,&task.binding,&task.caller,task.epoch,&cancel,false,None)
   .filter(|w|w.count==Some(task.count)).and_then(|w|{
    let deadline=task.until.min(w.until);
    let g=crate::provider_graph::sample_paused(u,&task.binding,deadline,&cancel,&task.target)?;
    // Confirm that the sensor did not change again during the graph read.
    let current=collect_wear(u,z,&task.pin,&task.binding,&task.caller,task.epoch,&cancel,false,None)?;
    (current.count==Some(task.count)).then_some(g.until.min(deadline).min(current.until))
   });
  g_object_unref(u);g_object_unref(z);
  g_idle_add(resume_finish,Box::into_raw(Box::new(task)).cast());
 });
 if result.is_err(){g_object_unref(bus as P);g_object_unref(bluez as P);refuse_pause(s,id);}
}
unsafe extern "C" fn resume_finish(data:P)->i32{
 let a=Box::from_raw(data.cast::<ResumeRead>());
 let s=&mut *(a.state as *mut State);
 let valid=||resume_match(s,&a)&&a.graph_until.is_some_and(|until|stamp().is_some_and(|n|n<until))&&
  owner(s.user,SHELL).as_deref()==Some(a.caller.as_str())&&pinned(s.user,&a.pin)&&
  owner(s.bluez,"org.bluez").as_deref()==Some(a.binding.owner.as_str())&&
  s.readback.pause.grant.as_ref().and_then(|g|g.resume.as_ref())
   .is_some_and(|r|stamp().is_some_and(|n|r.recheck(n,s.user,&a.target)));
 if !valid()||!resume_match(s,&a)||!a.graph_until.is_some_and(|until|stamp().is_some_and(|n|n<until)){
  refuse_pause(s,a.id);return 0
 }
 if a.baseline{
  let g=s.readback.pause.grant.as_mut().unwrap();
  g.baseline=true;g.resume_pending=false;
  s.readback.pause.outcome=Some("resume-armed");
  emit_handoff(s);
 }else{
  // Consume before sending; no retry or fallback. The graph and the D-Bus call
  // are not atomic, so an unobserved change can still race this instruction.
  s.readback.pause.disarm();
  s.readback.pause.wire_inflight=true;
  s.readback.pause.outcome=Some("resume-checking");
  let target=a.target.clone();
  crate::provider_pause::play(s.user,&target,Box::into_raw(a).cast());
 }
 0
}
pub(super) unsafe fn resume_ack(accepted:bool,data:P){
 let a=Box::from_raw(data.cast::<ResumeRead>());
 let s=&mut *(a.state as *mut State);
 s.readback.pause.wire_inflight=false;
 if s.readback.pause.serial==a.id&&s.readback.pause.outcome==Some("resume-checking"){
  let stable=accepted&&s.readback.scope.as_ref().is_some_and(|q|q.binding==a.binding&&q.owner==a.pin&&q.provider_epoch==a.epoch)&&
   owner(s.user,&a.target.name()).as_deref()==Some(a.target.unique());
  s.readback.pause.outcome=Some(if stable{"resume-accepted-unverified"}else{"resume-uncertain"});
  emit_handoff(s);
 }
}
