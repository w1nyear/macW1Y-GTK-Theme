//! Reconstructed opt-in private-pipe observer supervisor (no routing operations).
use crate::{c,g_idle_add,g_timeout_add,State,NONE,P,S};
use std::slice;
#[derive(Clone,Debug,Eq,PartialEq)]
pub struct Binding{pub epoch:u64,pub owner:String,pub device:String,pub adapter:String}
#[derive(Clone,Copy,Debug,Eq,PartialEq)]
pub enum MediaDemand{Unknown,Observed}
impl MediaDemand{
 pub fn label(self)->&'static str{match self{Self::Unknown=>"unknown",Self::Observed=>"observed"}}
}
#[derive(Clone,Copy,Debug,Default,Eq,PartialEq)]
enum Schema{#[default]V1,V2,V3}
#[derive(Clone,Copy,Debug,Eq,PartialEq)]
pub struct Evidence{pub playback:&'static str,pub capture:&'static str,pub communication:&'static str,pub media_demand:MediaDemand,pub idle_view:&'static str}
impl Evidence{
 pub fn checked_quiet_frame(frame:&[u8])->Option<Self>{
  let row=frame.strip_suffix(b"\n")?;
  if row.len()>MAX_FRAME||row.contains(&b'\n'){return None}
  Self::parse(row,Schema::V3)
 }

 pub const UNKNOWN:Self=Self{playback:"unknown",capture:"unknown",communication:"unknown",media_demand:MediaDemand::Unknown,idle_view:"unknown"};
 pub fn checked_graph_frame(frame:&[u8])->Option<MediaDemand>{
  if frame.len()>MAX_FRAME||!frame.ends_with(b"\n"){return None}
  Self::parse(&frame[..frame.len()-1],Schema::V2).map(|e|e.media_demand)
 }
 fn parse(line:&[u8],schema:Schema)->Option<Self>{
  let frame=std::str::from_utf8(line).ok()?.strip_prefix('{')?.strip_suffix('}')?;
  let mut fields=[None;8];
  for part in frame.split(','){
   let (key,value)=part.split_once(':')?;
   let i=match key.trim(){
    r#""schema""#=>0,r#""attachment""#=>1,r#""local_playback""#=>2,
    r#""local_capture""#=>3,r#""local_communication""#=>4,r#""iphone_state""#=>5,r#""local_media_demand""# if schema==Schema::V2=>6,
    r#""local_idle_view""# if schema==Schema::V3=>7,_=>return None,
   };
   if fields[i].replace(value.trim()).is_some(){return None}
  }
  if fields[0]?!=match schema{Schema::V1=>"1",Schema::V2=>"2",Schema::V3=>"3"}||fields[5]?!=r#""unknown""#{return None}
  let pick=|i:usize,allowed:&[&'static str]|{
   let text=fields[i]?.strip_prefix('"')?.strip_suffix('"')?;
   allowed.iter().copied().find(|v|*v==text)
  };
  let attach=pick(1,&["connected","disconnected","unknown"])?;
  let playback=pick(2,&["airpods","other","none","unknown"])?;
  let capture=pick(3,&["same-pair","other","none","unknown"])?;
  let communication=pick(4,&["observed","unknown"])?;
  let media_demand=match schema{
   Schema::V1|Schema::V3=>MediaDemand::Unknown,
   Schema::V2=>match pick(6,&["unknown","observed"])?{
    "observed" if attach=="connected"&&playback=="airpods"&&capture=="none"&&communication=="unknown"=>MediaDemand::Observed,
    "observed"=>return None,
    _=>MediaDemand::Unknown,
   },
  };
  let idle_view=if schema==Schema::V3{
   match pick(7,&["unknown","visible-busy","quiet-view"])?{
    "quiet-view" if attach!="connected"||playback!="none"||capture!="none"||communication!="unknown"=>return None,
    "visible-busy" if attach!="connected"=>return None,
    value=>value,
   }
  }else{"unknown"};
  Some(if attach=="connected"{Self{playback,capture,communication,media_demand,idle_view}}else{Self::UNKNOWN})
 }
}
#[derive(Default)]
pub struct Supervisor{cli:bool,guard_clear:bool,cli_restart_required:bool,schema:Schema,ui:Option<(String,Binding)>,current:Option<Binding>,serial:u64,retry_after_stop:bool,desired:Option<Binding>,job:Option<Job>,closing:bool}
struct Job{serial:u64,epoch:u64,schema:Schema,proc:P,buffer:Vec<u8>,pending:Option<Evidence>,queued:bool,stopping:bool}
struct Callback{state:P,serial:u64}
const HELPER:&str=match option_env!("AIRPODS_BUILD_TEST_LOCAL_HELPER"){
 Some(path) if cfg!(debug_assertions)=>path,
 _=>"/usr/libexec/apple-native/fedora-observations.py",
};
const MAX_FRAME:usize=256;
const READ_CHUNK:usize=512;
type Ready=unsafe extern "C" fn(P,P,P);

#[link(name="libgio-2.0.so.0",kind="dylib",modifiers="+verbatim")]
extern "C"{
 fn g_subprocess_newv(argv:*const S,flags:i32,error:*mut P)->P;
 fn g_subprocess_get_stdin_pipe(p:P)->P;
 fn g_subprocess_get_stdout_pipe(p:P)->P;
 fn g_subprocess_wait_async(p:P,cancel:P,cb:Ready,data:P);
 fn g_subprocess_wait_finish(p:P,r:P,error:*mut P)->i32;
 fn g_subprocess_send_signal(p:P,sig:i32);
 fn g_subprocess_force_exit(p:P);
 fn g_output_stream_write_all(p:P,data:*const u8,len:usize,written:*mut usize,cancel:P,error:*mut P)->i32;
 fn g_output_stream_close(p:P,cancel:P,error:*mut P)->i32;
 fn g_input_stream_read_bytes_async(p:P,len:usize,priority:i32,cancel:P,cb:Ready,data:P);
 fn g_input_stream_read_bytes_finish(p:P,r:P,error:*mut P)->P;
}
#[link(name="libglib-2.0.so.0",kind="dylib",modifiers="+verbatim")]
extern "C"{fn g_bytes_get_data(bytes:P,len:*mut usize)->*const u8;fn g_bytes_unref(bytes:P);}
#[link(name="libgobject-2.0.so.0",kind="dylib",modifiers="+verbatim")]
extern "C"{fn g_object_unref(p:P);}

impl Supervisor{
 pub fn new(cli:bool,media:bool,idle:bool)->Self{Self{cli:cli||media||idle,schema:if idle{Schema::V3}else if media{Schema::V2}else{Schema::V1},..Self::default()}}
 pub fn cli_restart_required(&self)->bool{self.cli_restart_required}
 pub unsafe fn set_guard(&mut self,clear:bool,state:P){
  self.guard_clear=clear;
  if !clear{self.ui=None;self.cli_restart_required|=self.cli;}
  self.reconcile(state);
 }
 pub fn active(&self)->bool{self.job.is_some()}
 pub fn review_ready(&self)->bool{self.job.as_ref().is_some_and(|j|!j.stopping&&!j.queued&&j.buffer.is_empty())}
 pub fn running(&self)->bool{self.job.as_ref().is_some_and(|j|!j.stopping)}
 pub fn source(&self)->&'static str{if self.cli{"cli"}else if self.ui.is_some(){"gnome-session"}else{"off"}}
 pub fn binding(&self)->Option<&Binding>{self.current.as_ref()}
 pub fn ui_owner(&self)->Option<&str>{self.ui.as_ref().map(|(owner,_)|owner.as_str())}
 pub unsafe fn sync(&mut self,binding:Option<Binding>,state:P){
  if self.ui.as_ref().is_some_and(|(_,grant)|Some(grant)!=binding.as_ref()){self.ui=None;}
  self.current=binding;
  self.reconcile(state);
 }
 pub unsafe fn set_ui(&mut self,enabled:bool,owner:&str,state:P)->bool{
  if self.closing||!self.guard_clear||self.cli_restart_required{return false}
  if self.cli{return true}
  if !enabled{self.ui=None;}
  else if self.ui.is_none(){
   let Some(binding)=self.current.clone().filter(|_|std::path::Path::new(HELPER).is_file()) else{return false};
   self.ui=Some((owner.into(),binding));
  }
  self.reconcile(state);
  self.ui.is_some()
 }
 pub unsafe fn revoke_ui(&mut self,state:P){
  if self.ui.take().is_some(){self.reconcile(state);}
 }
 unsafe fn reconcile(&mut self,state:P){
  let desired=if !self.closing&&self.guard_clear&&!self.cli_restart_required&&(self.cli||self.ui.is_some()){self.current.clone()}else{None};
  if self.desired==desired{return}
  self.desired=desired;
  if self.job.is_some(){self.retry_after_stop=self.desired.is_some();self.stop(state)}else{self.launch(state)}
 }
 pub unsafe fn close(&mut self,state:P){self.closing=true;self.ui=None;self.desired=None;self.stop(state);}
 unsafe fn launch(&mut self,state:P){
  let Some(b)=&self.desired else{return};
  if self.closing||self.job.is_some()||!std::path::Path::new(HELPER).is_file(){return}
  let Some(serial)=self.serial.checked_add(1) else{return};
  let mut command=["/usr/bin/python3","-B","-E","-s",HELPER,"--watch","--bound-stdin"].map(c).to_vec();
  if self.schema==Schema::V2{command.push(c("--local-media-demand"));}
  if self.schema==Schema::V3{command.push(c("--local-idle-view"));}
  let mut argv:Vec<_>=command.iter().map(|x|x.as_ptr()).collect();
  argv.push(std::ptr::null());
  let proc=g_subprocess_newv(argv.as_ptr(),1|4|32,std::ptr::null_mut()); // stdin/stdout pipes, stderr silenced
  if proc.is_null(){return}
  self.serial=serial;
  let epoch=b.epoch;
  let frame=format!(r#"{{"schema":1,"owner":"{}","path":"{}"}}"#,b.owner,b.device)+"\n";
  self.job=Some(Job{serial,epoch,schema:self.schema,proc,buffer:Vec::new(),pending:None,queued:false,stopping:false});
  g_subprocess_wait_async(proc,NONE,reaped,boxed(state,serial));
  let stdin=g_subprocess_get_stdin_pipe(proc);
  let wrote=g_output_stream_write_all(stdin,frame.as_ptr(),frame.len(),std::ptr::null_mut(),NONE,std::ptr::null_mut());
  let closed=g_output_stream_close(stdin,NONE,std::ptr::null_mut());
  if wrote==0||closed==0{self.stop(state);return}
  read(g_subprocess_get_stdout_pipe(proc),state,serial);
 }
 unsafe fn stop(&mut self,state:P){
  if let Some(j)=self.job.as_mut().filter(|j|!j.stopping){
   j.stopping=true;
   g_subprocess_send_signal(j.proc,15);
   g_timeout_add(1500,force,boxed(state,j.serial));
  }
 }
}
fn boxed(state:P,serial:u64)->P{Box::into_raw(Box::new(Callback{state,serial})).cast()}
unsafe fn read(pipe:P,state:P,serial:u64){
 g_input_stream_read_bytes_async(pipe,READ_CHUNK,0,NONE,read_done,boxed(state,serial))
}
unsafe extern "C" fn force(data:P)->i32{
 let c=Box::from_raw(data.cast::<Callback>());
 let s=&mut *c.state.cast::<State>();
 if let Some(j)=s.local.job.as_ref().filter(|j|j.serial==c.serial&&j.stopping){g_subprocess_force_exit(j.proc);}
 0
}
unsafe extern "C" fn reaped(proc:P,result:P,data:P){
 let c=Box::from_raw(data.cast::<Callback>());
 g_subprocess_wait_finish(proc,result,std::ptr::null_mut());
 let s=&mut *c.state.cast::<State>();
 if s.local.job.as_ref().is_some_and(|j|j.serial==c.serial){
  let job=s.local.job.take().unwrap();
  crate::local_evidence(s,job.epoch,Evidence::UNKNOWN);
  if s.local.closing{crate::g_main_loop_quit(s.main_loop);}
  else{
   if s.local.retry_after_stop || s.local.desired.as_ref().is_some_and(|b|b.epoch!=job.epoch){s.local.launch(c.state);}
   s.local.retry_after_stop=false;
   crate::emit_handoff(s);
  }
 }
 g_object_unref(proc);
}
unsafe extern "C" fn read_done(pipe:P,result:P,data:P){
 let c=Box::from_raw(data.cast::<Callback>());
 let bytes=g_input_stream_read_bytes_finish(pipe,result,std::ptr::null_mut());
 let s=&mut *c.state.cast::<State>();
 let current=s.handoff.local();
 let mut edge=false;
 let value=match s.local.job.as_mut().filter(|j|j.serial==c.serial&&!j.stopping){
  Some(j)=>{
   let mut len=0;
   let ptr=if bytes.is_null(){std::ptr::null()}else{g_bytes_get_data(bytes,&mut len)};
   if ptr.is_null()||len==0{None}else{consume_each(&mut j.buffer,slice::from_raw_parts(ptr,len),j.schema,|e|edge|=e!=current)}
  }
  None=>{if !bytes.is_null(){g_bytes_unref(bytes)}return}
 };
 if !bytes.is_null(){g_bytes_unref(bytes)}
 if edge||value.is_none(){
  s.connect.invalidate_release();
  if s.review.revoke(){crate::emit_handoff(s);}
 }
 match value{
  None=>{let epoch=s.local.job.as_ref().unwrap().epoch;crate::local_evidence(s,epoch,Evidence::UNKNOWN);s.local.stop(c.state);crate::emit_handoff(s);}
  Some(evidence)=>{
   if let Some(e)=evidence{
    let j=s.local.job.as_mut().unwrap();
    j.pending=Some(e);
    if !j.queued{j.queued=true;g_idle_add(publish,boxed(c.state,c.serial));}
   }
   read(pipe,c.state,c.serial);
  }
 }
}
unsafe extern "C" fn publish(data:P)->i32{
 let c=Box::from_raw(data.cast::<Callback>());
 let s=&mut *c.state.cast::<State>();
 let e=s.local.job.as_mut().filter(|j|j.serial==c.serial&&!j.stopping)
   .and_then(|j|{j.queued=false;Some((j.epoch,j.pending.take()?))});
 if let Some((epoch,e))=e{crate::local_evidence(s,epoch,e);}
 0
}
#[cfg(test)]
fn consume(buf:&mut Vec<u8>,chunk:&[u8],schema:Schema)->Option<Option<Evidence>>{consume_each(buf,chunk,schema,|_|{})}
fn consume_each(buf:&mut Vec<u8>,chunk:&[u8],schema:Schema,mut seen:impl FnMut(Evidence))->Option<Option<Evidence>>{
 let mut last=None;
 for &byte in chunk{
  if byte==b'\n'{let next=Evidence::parse(buf,schema)?;seen(next);last=Some(next);buf.clear();}
  else{if buf.len()>=MAX_FRAME{return None}buf.push(byte);}
 }
 Some(last)
}
#[test]
fn strict_frames(){
 let line=br#"{"schema":1,"attachment":"connected","local_playback":"airpods","local_capture":"same-pair","local_communication":"unknown","iphone_state":"unknown"}"#;
 let mut buf=Vec::new();
 assert_eq!(consume(&mut buf,line,Schema::V1),Some(None));
 assert_eq!(consume(&mut buf,b"\n",Schema::V1).unwrap().unwrap().playback,"airpods");
 assert!(consume(&mut buf,&[b'x';MAX_FRAME+1],Schema::V1).is_none());
 assert!(Evidence::parse(br#"{"schema":1,"iphone_state":"call"}"#,Schema::V1).is_none());
}
#[test]
fn media_only_for_exact_v2_frames_without_capture_or_phone_inference(){
 let frame=br#"{"schema":2,"attachment":"connected","local_playback":"airpods","local_capture":"none","local_communication":"unknown","iphone_state":"unknown","local_media_demand":"observed"}"#;
 assert_eq!(Evidence::parse(frame,Schema::V2).unwrap().media_demand,MediaDemand::Observed);
 assert!(Evidence::parse(frame,Schema::V1).is_none());
 let s=std::str::from_utf8(frame).unwrap();
 for (before,after) in [("\"schema\":2","\"schema\":1"),("\"none\"","\"same-pair\""),
                        ("\"attachment\":\"connected\"","\"attachment\":\"unknown\""),
                        ("\"iphone_state\":\"unknown\"","\"iphone_state\":\"call\""),
                        ("\"observed\"","true"),("\"airpods\"","\"other\"") ]{
  assert!(Evidence::parse(s.replace(before,after).as_bytes(),Schema::V2).is_none());
 }
 let missing=s.replace(",\"local_media_demand\":\"observed\"","");
 assert!(Evidence::parse(missing.as_bytes(),Schema::V2).is_none());
}
