//! Read-only exact-local graph corroboration on an authenticated wear hint.
//! Normal PipeWire socket activation can still race a successful preflight.
use super::provider_readback::{owner,small_call,u32v};
use crate::{local_helper::{Binding,Evidence,MediaDemand},proposal_review,tuple,vtext,P};
use std::{fs,io::{Read,Write},os::unix::fs::{FileTypeExt,MetadataExt},
 path::Path,process::{Command,Stdio},sync::atomic::{AtomicBool,Ordering}};
const SYSTEMD:&str="org.freedesktop.systemd1";
const UNIT:&str="org.freedesktop.systemd1.Unit";
const SERVICE:&str="org.freedesktop.systemd1.Service";
const PROPS:&str="org.freedesktop.DBus.Properties";
const SYSTEMD_PATH:&str="/org/freedesktop/systemd1";
const PIPEWIRE_UNIT:&str="pipewire.service";
const STOCK:&str="/usr/lib/systemd/user/pipewire.service";
const HELPER:&str=match option_env!("AIRPODS_BUILD_TEST_PROVIDER_GRAPH_HELPER"){
 Some(path) if cfg!(debug_assertions)=>path,
 _=>"/usr/libexec/apple-native/fedora-observations.py",
};
extern "C"{fn getuid()->u32;}
#[derive(Clone,Eq,PartialEq)]
pub struct Target{
 name:String,owner:String,credentials:[u64;6],route:Vec<[u64;3]>,
}
impl Target{
 pub fn name(&self)->String{format!("org.mpris.MediaPlayer2.{}",self.name)}
 pub fn unique(&self)->&str{&self.owner}
 pub fn pid(&self)->u32{self.credentials[0] as u32}
 // After a real reconnect the remote card/sink and its links may be made
 // anew. Still require the same verified local native client and stream on
 // the same core, plus a complete fresh route to the separately bound pair.
 fn same_local_stream(&self,new:&Self)->bool{
  self.name==new.name&&self.owner==new.owner&&self.credentials[..4]==new.credentials[..4]
 }
}
pub struct Graph{pub until:u64,pub demand:MediaDemand,pub count_decreased:bool,pub same_target:bool,pub target:Option<Target>}
fn proof(frame:&[u8],paused:bool)->Option<(MediaDemand,Option<Target>)>{
 if !frame.ends_with(b"\n")||frame.len()>1024{return None}
 let newline=frame.iter().position(|c|*c==b'\n')?+1;
 let demand=if paused{
  if &frame[..newline]!=b"retained-paused-route\n"{return None}
  MediaDemand::Observed
 } else { Evidence::checked_graph_frame(&frame[..newline])? };
 if demand==MediaDemand::Unknown{
  return (newline==frame.len()).then_some((demand,None))
 }
 let body=std::str::from_utf8(&frame[newline..]).ok()?.strip_suffix('\n')?;
 let mut fields=body.split('\t');
 let name=fields.next()?.strip_prefix("org.mpris.MediaPlayer2.")?;
 let owner_name=fields.next()?;
 if name.is_empty()||name.len()>180||!name.bytes().all(|c|c.is_ascii_alphanumeric()||b"_.-".contains(&c))||
  !crate::provider_guard::unique(owner_name)||owner_name.len()>35{return None}
 let numbers=fields.map(|s|s.parse::<u64>().ok().filter(|n|*n>0&&n.to_string()==s)).collect::<Option<Vec<_>>>()?;
 if !(9..=30).contains(&numbers.len())||(numbers.len()-6)%3!=0||numbers[0]>=2u64.pow(31){return None}
 let mut route=Vec::new();
 for r in numbers[6..].chunks_exact(3){
  let triple:[u64;3]=r.try_into().ok()?;
  if route.last().is_some_and(|prior|*prior>=triple){return None}
  route.push(triple);
 }
 Some((demand,Some(Target{name:name.into(),owner:owner_name.into(),credentials:numbers[..6].try_into().ok()?,route})))
}
fn trusted_local_daemon(pid:u32,runtime:&str)->bool{
 #[cfg(debug_assertions)]
 if let Some(mock)=option_env!("AIRPODS_BUILD_TEST_PROVIDER_GRAPH_PID"){
  if std::env::var("DBUS_SESSION_BUS_ADDRESS").is_ok_and(|a|a.starts_with("nonce-tcp:host=127.0.0.1,")){
   return mock.parse::<u32>().ok()==Some(pid);
  }
 }
 let proc=format!("/proc/{pid}");
 let uid=unsafe{getuid()};
 let socket=Path::new(runtime).join("pipewire-0");
 let got=fs::read_link(Path::new(&proc).join("exe")).ok().is_some_and(|p|p==Path::new("/usr/bin/pipewire"));
 got&&fs::metadata(&proc).is_ok_and(|m|m.uid()==uid)&&
  fs::symlink_metadata(socket).is_ok_and(|m|m.uid()==uid&&m.file_type().is_socket())
}
fn systemd_active(bus:P,runtime:&str)->Option<(String,u32)>{
 let systemd=owner(bus,SYSTEMD)?;
 // GetUnit finds an existing loaded unit; do not LoadUnit or StartUnit.
 let item=small_call(bus,&systemd,SYSTEMD_PATH,&format!("{SYSTEMD}.Manager"),"GetUnit",tuple(&[vtext(PIPEWIRE_UNIT)]))?
  .child(0)?.text("o")?;
 let properties=|iface:&str|small_call(bus,&systemd,&item,PROPS,"GetAll",tuple(&[vtext(iface)]))
  .filter(|v|v.ty("(a{sv})")).and_then(|v|v.child(0));
 let unit=properties(UNIT)?;
 if unit.field("Id","s").as_deref()!=Some(PIPEWIRE_UNIT)||unit.field("FragmentPath","s").as_deref()!=Some(STOCK)||
  unit.field("ActiveState","s").as_deref()!=Some("active")||unit.field("SubState","s").as_deref()!=Some("running"){return None}
 let main=properties(SERVICE)?.get("MainPID").and_then(u32v).filter(|n|*n>0)?;
 (owner(bus,SYSTEMD).as_deref()==Some(systemd.as_str())&&trusted_local_daemon(main,runtime)).then_some((systemd,main))
}
enum Mode<'a>{Quiet,Playing,Paused(&'a Target),Hd(Option<&'a str>)}
fn once(b:&Binding,runtime:&str,mode:Mode<'_>)->Option<Vec<u8>>{
 // Share the bounded private helper transport, never the command or proof mode.
 let mut command=Command::new("/usr/bin/timeout");
 command.args(["--kill-after=0.2s","1.2s","/usr/bin/python3","-B","-E","-s",HELPER,"--once","--bound-stdin"]);
 let claim=if let Mode::Hd(doc)=mode{Some(doc.unwrap_or("null"))}else{None};
 if claim.is_some(){command.arg("--private-hd-graph");}
 else if matches!(mode,Mode::Quiet){command.arg("--local-idle-view");}
 else{
  command.args(["--local-media-demand","--strict-sole-media","--private-exact-target"]);
  if let Mode::Paused(t)=mode{command.args(["--private-paused-player",&t.name()]);}
 }
 let mut child=command.env_remove("PIPEWIRE_CONFIG_DIR").env_remove("PIPEWIRE_CONFIG_PREFIX").env_remove("PIPEWIRE_CONFIG_NAME")
  .env_remove("SPA_PLUGIN_DIR").env_remove("PIPEWIRE_MODULE_DIR").env_remove("PIPEWIRE_CORE")
  .env_remove("PIPEWIRE_NO_CONFIG").env("PIPEWIRE_RUNTIME_DIR",runtime).env("PIPEWIRE_REMOTE","pipewire-0")
  .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
 let output=(||{
  let mut input=child.stdin.take()?;
  if let Some(claim)=claim{
   writeln!(input,r#"{{"schema":1,"owner":"{}","path":"{}","claim":{}}}"#,b.owner,b.device,claim).ok()?;
  }else{writeln!(input,r#"{{"schema":1,"owner":"{}","path":"{}"}}"#,b.owner,b.device).ok()?;}
  drop(input);
  let mut output=Vec::new();
  child.stdout.take()?.take(1025).read_to_end(&mut output).ok()?;
  (output.len()<=1024).then_some(output)
 })();
 if child.wait().ok()?.success(){output}else{None}
}
pub fn sample(bus:P,b:&Binding,wear_deadline:u64,cancel:&AtomicBool)->Option<Graph>{
 sample_state(bus,b,wear_deadline,cancel,None,false)
}
pub fn sample_paused(bus:P,b:&Binding,deadline:u64,cancel:&AtomicBool,target:&Target)->Option<Graph>{
 sample_state(bus,b,deadline,cancel,Some(target),false)
}
pub fn sample_returned_paused(bus:P,b:&Binding,deadline:u64,cancel:&AtomicBool,original:&Target)->Option<Graph>{
 sample_state(bus,b,deadline,cancel,Some(original),true)
}
fn sample_state(bus:P,b:&Binding,wear_deadline:u64,cancel:&AtomicBool,paused:Option<&Target>,returned:bool)->Option<Graph>{
 let at=proposal_review::now()?;
 let runtime=format!("/run/user/{}",unsafe{getuid()});
 if cancel.load(Ordering::Acquire)||at>=wear_deadline{return None}
 let pre=systemd_active(bus,&runtime)?;
 if cancel.load(Ordering::Acquire)||proposal_review::now()?>=wear_deadline{return None}
 let output=once(b,&runtime,paused.map_or(Mode::Playing,Mode::Paused))?;
 if cancel.load(Ordering::Acquire)||systemd_active(bus,&runtime)?!=pre{return None}
 let until=wear_deadline.min(at.checked_add(1500)?);
 if proposal_review::now()?>=until{return None}
 let (demand,target)=proof(&output,paused.is_some())?;
 if let Some(original)=paused{
  if !target.as_ref().is_some_and(|current|if returned{original.same_local_stream(current)}else{original==current}){return None}
 }
 Some(Graph{until,demand,count_decreased:false,same_target:false,target})
}

pub fn sample_quiet(bus:P,b:&Binding,deadline:u64)->Option<u64>{
 let until=deadline.min(proposal_review::now()?.checked_add(1500)?);
 let runtime=format!("/run/user/{}",unsafe{getuid()});
 let pre=systemd_active(bus,&runtime)?;
 if proposal_review::now()?>=until{return None}
 let output=once(b,&runtime,Mode::Quiet)?;
 if systemd_active(bus,&runtime)?!=pre||proposal_review::now()?>=until{return None}
 let e=Evidence::checked_quiet_frame(&output)?;
 (e.idle_view=="quiet-view"&&e.playback=="none"&&e.capture=="none"&&e.communication=="unknown").then_some(until)
}


/// Fixed read-only exact graph probe, no media I/O or capture.
pub fn sample_hd(bus:P,b:&Binding,deadline:u64,claim:Option<&str>)->bool{
 let Some(now)=proposal_review::now()else{return false};
 let until=deadline.min(now.saturating_add(1500));
 let runtime=format!("/run/user/{}",unsafe{getuid()});
 let Some(pre)=systemd_active(bus,&runtime)else{return false};
 if !proposal_review::now().is_some_and(|n|n<until){return false}
 once(b,&runtime,Mode::Hd(claim)).is_some_and(|o|o==b"hd-exact-graph\n")&&
  systemd_active(bus,&runtime).as_ref()==Some(&pre)&&proposal_review::now().is_some_and(|n|n<until)
}
