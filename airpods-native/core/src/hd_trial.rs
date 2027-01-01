//! Optional supervised HD broker. Owns one provider call/challenge, no audio
//! capture, profiles, routes, keys or provider launching.
use crate::{c,device_information,emit_handoff,local_helper::Binding,provider_graph,
 provider_guard,provider_readback::{owner,small_call,u32v},proposal_review,
 tuple,vtext,DBUS,NONE,P,State,V};
use std::{fs,ffi::CStr,os::unix::fs::{FileTypeExt,MetadataExt}};
const PROVIDER:&str=provider_guard::FOREIGN_NAME;
const OBSERVER:&str="org.airpodsnative.Observer1";
const SHELL:&str="org.gnome.Shell";
const PATH:&str="/PlasmaPods/LabBinding";
const BIND:&str="io.github.Lucenx9.PlasmaPods.LabBinding1";
const SOURCE:&str="io.github.Lucenx9.PlasmaPods.LabHdSource1";
const DBPATH:&str="/org/freedesktop/DBus";
const AACP:&str="74ec2172-0bad-4d01-8f77-997b2be0722a";
const SINK:&str="0000110b-0000-1000-8000-00805f9b34fb";
const WINDOW:u64=45_000;
const PREP:u64=12_000;
pub const XML:&str=r#"<method name="PrepareHdTrial"><arg type="s" direction="in"/><arg type="s" direction="out"/></method><method name="ConfirmHdTrial"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="b" direction="out"/></method><method name="RefreshHdTrial"><arg type="s" direction="in"/><arg type="b" direction="out"/></method><method name="StopHdTrial"><arg type="s" direction="in"/><arg type="b" direction="out"/></method>"#;

#[link(name="libgio-2.0.so.0",kind="dylib",modifiers="+verbatim")]
extern "C"{fn g_dbus_connection_get_unique_name(p:P)->crate::S;}
#[link(name="libglib-2.0.so.0",kind="dylib",modifiers="+verbatim")]
extern "C"{
 fn g_unix_fd_add(fd:i32,flags:i32,cb:unsafe extern "C" fn(i32,i32,P)->i32,d:P)->u32;
 fn g_variant_get_uint64(p:P)->u64;
 fn g_variant_new_uint64(u:u64)->P;
}
extern "C"{fn read(fd:i32,b:*mut u8,n:usize)->isize;fn getuid()->u32;}

#[derive(Clone,Eq,PartialEq)] struct Pin{owner:String,pid:u32,uid:u32,managed:Option<crate::managed_provider::ManagedPin>}
#[derive(Clone,Eq,PartialEq)] struct Scope{pin:Pin,binding:Binding,provider_epoch:u64,observer:String,shell:String}
struct Offer{scope:Scope,ticket:String,until:u64}
struct Active{scope:Scope,until:u64}
#[derive(Default)] pub struct Hd{
 pub enabled:bool,token:Option<[u8;32]>,token_until:u64,pin:Option<Pin>,offer:Option<Offer>,active:Option<Active>,
 deadline:u32,input_id:u32,bytes:Vec<u8>,outcome:&'static str,source:bool,source_until:u64,
}
fn now()->u64{proposal_review::now().unwrap_or(u64::MAX)}
fn uint(v:V)->Option<u64>{v.ty("t").then(||unsafe{g_variant_get_uint64(v.0)})}
fn boolv(v:V)->Option<bool>{v.ty("b").then(||unsafe{crate::g_variant_get_boolean(v.0)!=0})}
fn token(s:&str)->Option<[u8;32]>{s.as_bytes().try_into().ok().filter(|a:&[u8;32]|a.iter().all(|&b|b.is_ascii_digit()||b"abcdef".contains(&b)))}
fn valid_pipe(frame:&[u8])->Option<(Pin,[u8;32])>{
 let x=std::str::from_utf8(frame).ok()?.strip_suffix('\n')?;
 let t=x.split(' ').collect::<Vec<_>>();
 if t.len()!=4||!provider_guard::unique(t[0])||t[0].len()>35{return None}
 let parse=|s:&str|s.parse::<u32>().ok().filter(|n|n.to_string()==s);
 Some((Pin{owner:t[0].into(),pid:parse(t[1]).filter(|&n|n>1)?,uid:parse(t[2]).filter(|&n|n>0)?,managed:None},token(t[3])?))
}
fn own(bus:P)->Option<String>{
 if bus.is_null(){return None}
 let p=unsafe{g_dbus_connection_get_unique_name(bus)};
 (!p.is_null()).then(||unsafe{CStr::from_ptr(p)}.to_str().ok().map(str::to_owned)).flatten()
}
fn normal_bus(uid:u32)->bool{
 #[cfg(debug_assertions)]
 if option_env!("AIRPODS_TEST_HD_PROVIDER_PID").is_some()&&std::env::var("DBUS_SESSION_BUS_ADDRESS").is_ok_and(|a|a.starts_with("nonce-tcp:host=127.0.0.1,")){return true}
 let p=format!("/run/user/{uid}/bus");
 uid!=0&&std::env::var("DBUS_SESSION_BUS_ADDRESS").is_ok_and(|a|a==format!("unix:path={p}"))&&
  fs::symlink_metadata(p).is_ok_and(|m|m.file_type().is_socket()&&m.uid()==uid)
}
fn pinned(bus:P,pin:&Pin)->bool{
 if let Some(m)=pin.managed.as_ref(){return m.current(bus)}
 if pin.uid!=unsafe{getuid()}||!normal_bus(pin.uid)||owner(bus,PROVIDER).as_deref()!=Some(&pin.owner){return false}
 let cred=|m|small_call(bus,DBUS,DBPATH,DBUS,m,tuple(&[vtext(&pin.owner)]))
  .filter(|v|v.ty("(u)")).and_then(|v|v.child(0)).and_then(u32v);
 let pid=cred("GetConnectionUnixProcessID");
 #[cfg(debug_assertions)]
 let pid=pid.or_else(||option_env!("AIRPODS_TEST_HD_PROVIDER_PID")
  .filter(|_|std::env::var("DBUS_SESSION_BUS_ADDRESS").is_ok_and(|a|a.starts_with("nonce-tcp:host=127.0.0.1,")))
  .and_then(|s|s.parse().ok()));
 pid==Some(pin.pid)&&cred("GetConnectionUnixUser")==Some(pin.uid)&&owner(bus,PROVIDER).as_deref()==Some(&pin.owner)
}
fn exact_pair(s:&State,b:&Binding)->bool{
 if s.sleeping||owner(s.bluez,"org.bluez").as_deref()!=Some(&b.owner){return false}
 let Some(records)=small_call(s.bluez,&b.owner,"/","org.freedesktop.DBus.ObjectManager","GetManagedObjects",NONE)
  .filter(|v|v.ty("(a{oa{sa{sv}}})")).and_then(|v|v.child(0)).filter(|v|v.count()<=4096)else{return false};
 let check=(||{
  let mut exact=None;let mut powered=false;
  for i in 0..records.count(){
   let row=records.child(i)?;let path=row.child(0)?.text("o")?;let interfaces=row.child(1)?;
   if path==b.adapter{let ad=interfaces.get("org.bluez.Adapter1")?;powered=ad.truth("Powered")&&
    ad.get("PowerState").is_none_or(|v|v.text("s").as_deref()==Some("on"));}
   let Some(d)=interfaces.get("org.bluez.Device1")else{continue};
   if !d.truth("Connected"){continue}
   let arr=d.get("UUIDs").filter(|v|v.ty("as")&&(1..=128).contains(&v.count()))?;
   let has=|key:&str|(0..arr.count()).any(|j|arr.child(j).and_then(|v|v.text("s")).is_some_and(|v|v.eq_ignore_ascii_case(key)));
   if !has(AACP){continue}
   if path!=b.device||exact.is_some()||!has(SINK)||!d.truth("Paired")||!d.truth("ServicesResolved")||
    d.get("Blocked").and_then(boolv)!=Some(false)||d.field("Adapter","o").as_deref()!=Some(&b.adapter){return None}
   exact=Some(path);
  }
  Some(powered&&exact.is_some()&&device_information::is_a3047_9b47(&records,&b.device))
 })();
 check==Some(true)&&owner(s.bluez,"org.bluez").as_deref()==Some(&b.owner)
}
fn scoped(s:&State,p:&Pin,shell:&str)->Option<Scope>{
 if !s.provider_watched||s.provider!=crate::ProviderState::Present||!pinned(s.user,p)||
  p.managed.is_none()&&!crate::managed_provider::competing_clear(s){return None}
 let obs=own(s.user)?;
 if owner(s.user,OBSERVER).as_ref()!=Some(&obs)||owner(s.user,SHELL).as_deref()!=Some(shell){return None}
 let b=s.local.binding().filter(|b|s.handoff.epoch()==Some(b.epoch)&&exact_pair(s,b))?.clone();
 if p.managed.is_some()&&crate::managed_provider::hd_scope(s,&b).is_none(){return None}

 let ep=small_call(s.user,&p.owner,PATH,BIND,"CheckSelectedBinding",tuple(&[vtext(&b.device),vtext(&b.adapter)]))
  .filter(|v|v.ty("(bt)")).and_then(|v|(v.child(0).and_then(boolv)==Some(true)).then(||v.child(1).and_then(uint)).flatten())?;
 (ep!=0&&pinned(s.user,p)).then(||Scope{pin:p.clone(),binding:b,provider_epoch:ep,observer:obs,shell:shell.into()})
}
#[derive(Eq,PartialEq)] struct Claim{pid:u32,uid:u32,tick:u64,tag:String}
fn parse_claim(v:&V,epoch:u64,uid:u32)->Option<Option<Claim>>{
 if !v.ty("(tuuts)"){return None}
 let e=uint(v.child(0)?)?;let p=u32v(v.child(1)?)?;let u=u32v(v.child(2)?)?;
 let t=uint(v.child(3)?)?;let tag=v.child(4)?.text("s")?;
 if (e,p,u,t)==(0,0,0,0)&&tag.is_empty(){return Some(None)}
 if e!=epoch||p<=1||u!=uid||t==0||token(&tag).is_none(){return None}
 Some(Some(Claim{pid:p,uid:u,tick:t,tag}))
}
fn claim(s:&State,q:&Scope)->Option<Option<Claim>>{
 let data=small_call(s.user,&q.pin.owner,PATH,SOURCE,"GetTrialHdSource",
  tuple(&[vtext(&q.binding.device),vtext(&q.binding.adapter)]))?;
 parse_claim(&data,q.provider_epoch,q.pin.uid)
}
fn child_live(v:&Claim,provider:u32)->bool{
 let proc=format!("/proc/{}",v.pid);
 let Ok(m)=fs::metadata(&proc)else{return false};
 let Ok(body)=fs::read_to_string(format!("{proc}/stat"))else{return false};
 let Some((_,tail))=body.rsplit_once(") ")else{return false};
 let cols=tail.split_whitespace().collect::<Vec<_>>();
 m.uid()==v.uid&&cols.first().is_some_and(|s|!["Z","X","x"].contains(s))&&
  cols.get(1).and_then(|s|s.parse::<u32>().ok())==Some(provider)&&
  cols.get(19).and_then(|s|s.parse::<u64>().ok())==Some(v.tick)&&
  fs::read_link(format!("{proc}/exe")).is_ok_and(|p|p==std::path::Path::new("/usr/bin/pw-cat"))
}
fn set(s:&State,q:&Scope,on:bool,secret:&str)->bool{
 small_call(s.user,&q.pin.owner,PATH,BIND,"SetTrialHd",tuple(&[
  vtext(&q.binding.device),vtext(&q.binding.adapter),
  unsafe{g_variant_new_uint64(q.provider_epoch)},unsafe{crate::g_variant_new_boolean(i32::from(on))},vtext(secret)]))
  .filter(|v|v.ty("(b)")).and_then(|v|v.child(0)).and_then(boolv)==Some(true)
}
fn still_owner(s:&State,q:&Scope)->bool{
 pinned(s.user,&q.pin)&&own(s.user).as_ref()==Some(&q.observer)&&owner(s.user,OBSERVER).as_ref()==Some(&q.observer)
}
fn stop_exact(s:&State,q:&Scope)->bool{
 // Same previously authorized unique provider, observer and immutable
 // provider epoch only; no re-resolution, fallback or retry.
 still_owner(s,q)&&set(s,q,false,"")
}
impl Hd{
 pub(super) unsafe fn begin(&mut self,data:P){
  if self.enabled&&fs::read_link("/proc/self/fd/0").is_ok_and(|x|x.to_str().is_some_and(|x|x.starts_with("pipe:[")&&x.ends_with(']'))){
   self.input_id=g_unix_fd_add(0,1|8|16|32,input,data);
  }
 }
 pub fn status(&self)->String{
  let state=if self.active.is_some(){"armed-unverified"}else if self.offer.is_some(){"confirmation-required"}
   else if self.token.is_some()&&now()<self.token_until{"available"}else if self.outcome.is_empty(){"unavailable"}else{self.outcome};
  let source=if self.active.is_some()&&self.source&&now()<self.source_until{"bound-graph"}else{"unknown"};
  format!(r#"{{"state":"{state}","source":"{source}","physical_duplex_verified":false}}"#)
 }
}

pub(super) unsafe fn install_managed(s:&mut State,managed:crate::managed_provider::ManagedPin,mut secret:[u8;32],b:&Binding,d:P)->bool{
 let p=Pin{owner:managed.owner.clone(),pid:managed.pid,uid:managed.uid,managed:Some(managed)};
 let ok=(||{
  let shell=owner(s.user,SHELL)?;
  let current=scoped(s,&p,&shell).filter(|q|&q.binding==b)?;
  let stop=crate::managed_provider::hd_scope(s,b)?;
  if !provider_graph::sample_hd(s.user,b,stop,None)||scoped(s,&p,&shell).as_ref()!=Some(&current)||
      claim(s,&current)!=Some(None){return None}
  Some(stop)
 })();
 if let Some(until)=ok{
  s.hd.pin=Some(p);s.hd.token=Some(secret);s.hd.token_until=now().saturating_add(WINDOW).min(until);
  schedule(s,d);return true
 }
 secret.fill(0);false
}
unsafe extern "C" fn input(fd:i32,cond:i32,d:P)->i32{
 let s=&mut *d.cast::<State>();let h=&mut s.hd;
 let mut buf=[0;129];
 let n=if cond&(8|32)!=0{-1}else{read(fd,buf.as_mut_ptr(),buf.len())};
 if n>0&&h.bytes.len()+n as usize<=128{h.bytes.extend_from_slice(&buf[..n as usize]);buf.fill(0);return 1}
 let parsed=if n==0{valid_pipe(&h.bytes)}else{None};
 h.input_id=0;h.bytes.fill(0);h.bytes.clear();buf.fill(0);
 if let Some((p,mut secret))=parsed{
  if pinned(s.user,&p)&&own(s.user).is_some_and(|x|owner(s.user,OBSERVER).as_ref()==Some(&x))&&s.provider_watched&&crate::managed_provider::competing_clear(s){
   s.hd.pin=Some(p);s.hd.token=Some(secret);s.hd.token_until=now().saturating_add(WINDOW);schedule(s,d);emit_handoff(s);return 0
  }
  secret.fill(0);
 }
 0
}
unsafe fn schedule(s:&mut State,data:P){
 if s.hd.deadline!=0{crate::g_source_remove(s.hd.deadline);s.hd.deadline=0;}
 let w=s.hd.active.as_ref().map(|x|if s.hd.source{x.until.min(s.hd.source_until)}else{x.until}).or_else(||s.hd.offer.as_ref().map(|x|x.until));
 let Some(until)=w.into_iter().chain(s.hd.token.as_ref().map(|_|s.hd.token_until)).min()else{return};
 s.hd.deadline=crate::g_timeout_add(until.saturating_sub(now()).clamp(1,WINDOW) as u32,expire,data);
}
unsafe extern "C" fn expire(d:P)->i32{
 let s=&mut *d.cast::<State>();s.hd.deadline=0;
 if s.hd.active.as_ref().is_some_and(|a|now()>=a.until)||s.hd.token.is_some()&&now()>=s.hd.token_until{
  if s.hd.pin.as_ref().is_some_and(|p|p.managed.is_some()){crate::managed_provider::stop(s);}
  else{revoke(s,true);}
 }
 else if s.hd.active.is_some(){s.hd.source=false;schedule(s,d);}
 else{s.hd.offer=None;schedule(s,d);}
 emit_handoff(s);0
}
pub unsafe fn revoke(s:&mut State,consume:bool){
 if !s.hd.enabled{return}
 if s.hd.deadline!=0{crate::g_source_remove(s.hd.deadline);s.hd.deadline=0;}
 if consume {
  if let Some(mut t)=s.hd.token.take(){t.fill(0);}
  s.hd.pin=None;
 }
 s.hd.offer=None;s.hd.source=false;
 if let Some(active)=s.hd.active.take(){
  s.hd.outcome=if stop_exact(s,&active.scope){"stopped"}else{"stop-unconfirmed"};
 }
}
pub unsafe fn bluez_edge(s:&mut State,member:&[u8],path:Option<&str>,args:P){
 if !s.hd.enabled||(s.hd.token.is_none()&&s.hd.active.is_none()){return}
 let Some(b)=s.hd.active.as_ref().map(|a|&a.scope.binding).or_else(||s.local.binding())else{return};
 let relevant=|p:&str|p==b.device||p==b.adapter||p.starts_with(&format!("{}/",b.device));
 let get=|i|V::new(crate::g_variant_get_child_value(args,i));
 let revoke_it=match member{
  b"NameOwnerChanged"=>true,
  b"InterfacesRemoved"=>get(0).and_then(|v|v.text("o")).is_some_and(|p|relevant(&p)),
  b"PropertiesChanged" if path.is_some_and(relevant)=>{
   let m=get(1);let inv=get(2);
   ["Connected","Paired","Blocked","Powered","PowerState","ServicesResolved","Address","Adapter","Value","UUIDs","Service"]
    .iter().any(|key|m.as_ref().is_some_and(|v|v.get(key).is_some())||
      inv.as_ref().is_some_and(|v|(0..v.count()).any(|i|v.child(i).and_then(|x|x.text("s")).as_deref()==Some(*key))))
  }
  _=>false
 };
 if revoke_it{revoke(s,true);emit_handoff(s)}
}
pub unsafe fn provider_edge(s:&mut State,old:&str,new:&str){
 if s.hd.enabled&&(!old.is_empty()||s.hd.pin.as_ref().is_some_and(|p|p.owner!=new)){revoke(s,true);}
}
fn reply(i:P,ok:bool){unsafe{crate::g_dbus_method_invocation_return_value(i,tuple(&[crate::g_variant_new_boolean(i32::from(ok))]));}}
fn word(i:P,text:&str){unsafe{crate::g_dbus_method_invocation_return_value(i,tuple(&[vtext(text)]));}}
pub unsafe fn dispatch(s:&mut State,method:&[u8],caller:Option<&str>,args:P,inv:P,data:P){
 let Some(shell)=caller.filter(|&x|owner(s.user,SHELL).as_deref()==Some(x))else{
  crate::g_dbus_method_invocation_return_dbus_error(inv,c("org.freedesktop.DBus.Error.AccessDenied").as_ptr(),
   c("Current GNOME Shell owner required").as_ptr());return
 };
 let get=|i|V::new(crate::g_variant_get_child_value(args,i)).and_then(|v|v.text("s"));
 let expected=get(0);
 if method==b"StopHdTrial"{
  let prior=s.hd.active.as_ref().map(|a|a.scope.binding.epoch)
   .or_else(||s.hd.offer.as_ref().map(|a|a.scope.binding.epoch));
  if prior.is_some_and(|e|expected.as_deref()==Some(&e.to_string())){
   if s.hd.active.is_some()&&s.hd.pin.as_ref().is_some_and(|p|p.managed.is_some()){crate::managed_provider::stop(s);}
   else{revoke(s,false);}
   emit_handoff(s);reply(inv,true);
  }
  else{reply(inv,false)}return
 }
 if method==b"PrepareHdTrial"{
  let offer=if s.hd.token.is_some()&&now()<s.hd.token_until&&s.hd.active.is_none()&&s.hd.offer.is_none(){
   s.hd.pin.as_ref().and_then(|p|scoped(s,p,shell)).filter(|q|expected.as_deref()==Some(&q.binding.epoch.to_string()))
    .filter(|q|claim(s,q)==Some(None))
    .and_then(|q|Some(Offer{scope:q,ticket:proposal_review::ticket()?,until:now().checked_add(PREP)?.min(s.hd.token_until)}))
  }else{None};
  let txt=offer.as_ref().map(|x|x.ticket.clone()).unwrap_or_default();
  if offer.is_some(){s.hd.offer=offer;schedule(s,data);emit_handoff(s);}
  word(inv,&txt);return
 }
 if method==b"RefreshHdTrial"{
  s.hd.source=false;
  let accepted=(||{
   let a=s.hd.active.as_ref().filter(|a|now()<a.until&&a.scope.shell==shell&&expected.as_deref()==Some(&a.scope.binding.epoch.to_string()))?;
   if scoped(s,&a.scope.pin,shell).as_ref()!=Some(&a.scope){return None}
   let w=claim(s,&a.scope)??;
   if !child_live(&w,a.scope.pin.pid){return None}
   let evidence=format!(r#"[{},{},{},{},"{}",{}]"#,a.scope.provider_epoch,w.pid,w.uid,w.tick,w.tag,a.scope.pin.pid);
   (provider_graph::sample_hd(s.user,&a.scope.binding,a.until,Some(&evidence))&&
    scoped(s,&a.scope.pin,shell).as_ref()==Some(&a.scope)&&claim(s,&a.scope)==Some(Some(w))).then_some(a.until)
  })();
  if let Some(until)=accepted{s.hd.source=true;s.hd.source_until=until.min(now().saturating_add(1500));}
  schedule(s,data);emit_handoff(s);reply(inv,accepted.is_some());return
 }
 let Some(offer)=s.hd.offer.as_ref().filter(|o|o.scope.shell==shell&&
  expected.as_deref()==Some(&o.scope.binding.epoch.to_string())&&get(1).as_deref()==Some(&o.ticket)&&now()<o.until)
 else{reply(inv,false);return};
 let q=offer.scope.clone();let until=offer.until;
 if scoped(s,&q.pin,shell).as_ref()!=Some(&q)||!provider_graph::sample_hd(s.user,&q.binding,until,None)||
  claim(s,&q)!=Some(None)||scoped(s,&q.pin,shell).as_ref()!=Some(&q)||now()>=until{
   if q.pin.managed.is_some()&&crate::managed_provider::hd_scope(s,&q.binding).is_none(){crate::managed_provider::stop(s);}
   else{revoke(s,false);}
   emit_handoff(s);reply(inv,false);return
 }
 let Some(mut secret)=s.hd.token.take()else{reply(inv,false);return};
 let sent_until=now().saturating_add(WINDOW).min(if q.pin.managed.is_some(){
  crate::managed_provider::hd_scope(s,&q.binding).unwrap_or(0)
 }else{u64::MAX});
 if sent_until<=now(){secret.fill(0);revoke(s,true);emit_handoff(s);reply(inv,false);return}
 s.hd.offer=None;
 let ack=set(s,&q,true,std::str::from_utf8(&secret).unwrap());
 secret.fill(0);
 let ok=ack&&now()<sent_until&&scoped(s,&q.pin,shell).as_ref()==Some(&q);
 if ok{s.hd.active=Some(Active{scope:q,until:sent_until});s.hd.outcome="";}
 else{let _=stop_exact(s,&q);if q.pin.managed.is_some(){crate::managed_provider::stop(s);}s.hd.outcome="arm-unconfirmed";}
 schedule(s,data);emit_handoff(s);reply(inv,ok);
}

#[test] fn hd_private_bootstrap_strict() {
 assert!(valid_pipe(b":1.7 820 1000 0123456789abcdef0123456789abcdef\n").is_some());
 for bad in [b":1.7 820 0 0123456789abcdef0123456789abcdef\n".as_slice(),
  b":1.7 820 1000 0123456789ABCDEF0123456789ABCDEF\n",
  b":1.7 820 1000 0123456789abcdef0123456789abcdef\n\n",
  b"io.github.X 820 1000 0123456789abcdef0123456789abcdef\n"]{assert!(valid_pipe(bad).is_none());}
}
