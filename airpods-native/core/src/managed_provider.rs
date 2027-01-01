//! Prerequisite for an optional, explicitly authorized supervised provider.
//! Separate opt-in call path, no external pin or pre-rotation action authority.
use crate::{local_helper::Binding,provider_guard,provider_readback::{owner,small_call,u32v},tuple,vtext,DBUS,P};
use std::{fs::{self,File,Metadata,OpenOptions},io::{self,Read,Seek,SeekFrom,Write},
 os::{fd::AsRawFd,unix::fs::{DirBuilderExt,FileTypeExt,MetadataExt,OpenOptionsExt,PermissionsExt}},
 path::{Path,PathBuf},process::{Child,Command,Stdio}};
use std::os::unix::process::CommandExt;
#[derive(Clone,Copy,Default,Eq,PartialEq)]
pub(super) enum Mode{#[default] Interactive, Events, Ear, Hd}
struct Binary { path:&'static str, digest:&'static str,bytes:u64,marker:&'static str }
impl Mode{
 fn binary_uid(self)->u32{
  if self==Self::Interactive{unsafe{getuid()}}else{0}
 }
 fn label(self)->&'static str{match self{Self::Interactive=>"interactive",Self::Events=>"readback-events",Self::Ear=>"ear-session",Self::Hd=>"hd-trial"}}
 fn window(self)->Option<u64>{
  match self{
   Self::Interactive=>None,
   Self::Ear|Self::Events=>Some(1_800_000),
   Self::Hd=>Some(95_000),
  }
 }
 fn bin(self)->Binary{match self{
  Self::Interactive=>Binary{path:"/home/USER/.local/state/airpods-native/controls-0f9819e9365c",
    digest:"0f9819e9365c7b8eb5c854848d7ccf13a7b7b4068ccc625f170efa3c33487dcd",bytes:11211904,
    marker:"PLASMAPODS_LAB_COMBINED_CONTROL"},
  Self::Events=>Binary{path:"/usr/libexec/apple-native/plasmapods-scoped-readback-events",
    digest:"6c6b6ee84dad4a5ce4e3a8884b468fb3da486f8796f030646c25214e9278ae3c",bytes:10_076_104,
    marker:"PLASMAPODS_LAB_READBACK_EVENTS"},
  Self::Ear=>Binary{path:"/usr/libexec/apple-native/plasmapods-scoped-wear-transition",
    digest:"89cef62b01f42b3abad84f170a44fa3355cb3e2d786b49d09ae52fe95c621354",bytes:10_170_576,
    marker:"PLASMAPODS_LAB_WEAR_TRANSITIONS"},
  Self::Hd=>Binary{path:"/usr/libexec/apple-native/plasmapods-scoped-attested-hd",
    digest:"4d436c78efdab81dbd343693e089d8f7fffa1cceca0d76c6ccb2f530c33b83a1",bytes:10_008_168,
    marker:"PLASMAPODS_EXPERIMENTAL_FDK_LAB"},
 }}
}
const PROVIDER:&str="io.github.Lucenx9.PlasmaPods";
const BUS_PATH:&str="/org/freedesktop/DBus";
const OBSERVER:&str="org.airpodsnative.Observer1";
const SHELL:&str="org.gnome.Shell";
const START_MS:u64=3000;
const AACP:&str="74ec2172-0bad-4d01-8f77-997b2be0722a";
const OTHER:[&str;3]=["io.github.anoryth.EarPort","com.superwhisper.Pods","org.costa.AirPods"];

extern "C"{fn getuid()->u32;fn geteuid()->u32;fn getppid()->i32;fn prctl(option:i32,...)->i32;}
#[derive(Clone,Copy,Eq,PartialEq)] struct Inode(u64,u64);
impl Inode{fn from(m:&Metadata)->Self{Self(m.dev(),m.ino())}}
struct VerifiedElf{file:File,identity:Inode}
fn denied()->io::Error{io::Error::new(io::ErrorKind::PermissionDenied,"managed provider prerequisites unavailable")}
fn stock_dir(p:&Path)->io::Result<()>{
 let meta=fs::symlink_metadata(p)?;
 if !meta.is_dir()||meta.uid()!=0||meta.mode()&0o022!=0{return Err(denied())}
 Ok(())
}
fn verified_expected(file:&mut File,uid:u32,bytes:u64,expected:&str,perms:u32)->io::Result<Inode>{
 let m=file.metadata()?;
 if !m.is_file()||m.uid()!=uid||m.len()!=bytes||m.nlink()!=1||m.mode()&0o7777!=perms {
  return Err(denied())
 }
 let mut elf=[0;20];
 file.read_exact(&mut elf)?;
 if &elf[..7]!=b"\x7fELF\x02\x01\x01"||
    !matches!(u16::from_le_bytes([elf[16],elf[17]]),2|3)||[elf[18],elf[19]]!=[62,0]{return Err(denied())}
 file.seek(SeekFrom::Start(0))?;
 let out=Command::new("/usr/bin/sha256sum").arg("-").stdin(Stdio::from(file.try_clone()?))
  .env_clear().stderr(Stdio::null()).output()?;
 if !out.status.success()||out.stdout!=format!("{expected}  -\n").as_bytes(){return Err(denied())}
 file.seek(SeekFrom::Start(0))?;
 let again=file.metadata()?;
 if Inode::from(&again)!=Inode::from(&m)||again.len()!=m.len()||again.mode()!=m.mode()||
  again.mtime()!=m.mtime()||again.mtime_nsec()!=m.mtime_nsec()||
  again.ctime()!=m.ctime()||again.ctime_nsec()!=m.ctime_nsec(){return Err(denied())}
 Ok(Inode::from(&again))
}
#[cfg(debug_assertions)]
fn fixture_bus()->Option<String>{
 option_env!("AIRPODS_BUILD_TEST_MANAGED_CHILD")?;
 std::env::var("DBUS_SESSION_BUS_ADDRESS").ok().filter(|v|v.starts_with("nonce-tcp:host=127.0.0.1,"))
}
const FDK_PATH:&str="/usr/libexec/apple-native/plasmapods-flv-eld-pcm";
const FDK_DIGEST:&str="04b49d2aee356c37a568498ec4999cc30b29d3eb547cba2cc94190ea55454e7f";
const FDK_BYTES:u64=13_232;
struct Secret([u8;32]);
impl Secret{
 fn make()->Option<Self>{
  let text=crate::proposal_review::ticket()?;
  Some(Self(text.as_bytes().try_into().ok()?))
 }
 fn as_str(&self)->&str{std::str::from_utf8(&self.0).unwrap()}
}
impl Drop for Secret{fn drop(&mut self){self.0.fill(0);}}
struct FixedFdk{dir:PathBuf,dir_id:Inode,file_id:Option<Inode>,uid:u32}
impl FixedFdk{
 fn source_path()->(&'static str,u32){
  #[cfg(debug_assertions)]
  if fixture_bus().is_some(){
   if let Some(path)=option_env!("AIRPODS_BUILD_TEST_MANAGED_FDK_SOURCE"){return (path,unsafe{getuid()})}
  }
  (FDK_PATH,0)
 }
 fn ready()->bool{
  let (src,uid)=Self::source_path();
  fs::symlink_metadata(src).is_ok_and(|m|m.is_file()&&m.uid()==uid&&m.mode()&0o7777==0o755&&m.len()==FDK_BYTES)
 }
 fn stage(runtime:&Path)->io::Result<Self>{
  let uid=unsafe{getuid()};
  let m=fs::symlink_metadata(runtime)?;
  if !m.is_dir()||m.uid()!=uid||m.mode()&0o7777!=0o700{return Err(denied())}
  let (src,root_uid)=Self::source_path();
  if root_uid==0{for p in ["/","/usr","/usr/libexec","/usr/libexec/apple-native"]{stock_dir(Path::new(p))?;}}
  let mut file=OpenOptions::new().read(true).custom_flags(0o400000|0o4000).open(src)?;
  verified_expected(&mut file,root_uid,FDK_BYTES,FDK_DIGEST,0o755)?;
  let dir=runtime.join("plasmapods-fdk-lab");
  // Never adopt, replace, or delete an existing directory.
  fs::DirBuilder::new().mode(0o700).create(&dir)?;
  let id=Inode::from(&fs::symlink_metadata(&dir)?);
  let mut held=Self{dir,dir_id:id,file_id:None,uid};
  let path=held.dir.join("flv-eld-pcm");
  let mut out=OpenOptions::new().read(true).write(true).create_new(true).mode(0o700)
   .custom_flags(0o400000|0o4000).open(path)?;
  held.file_id=Some(Inode::from(&out.metadata()?));
  let written=io::copy(&mut file.take(FDK_BYTES+1),&mut out)?;
  if written!=FDK_BYTES{return Err(denied())}
  out.set_permissions(fs::Permissions::from_mode(0o700))?;
  out.seek(SeekFrom::Start(0))?;
  if !held.current(){return Err(denied())}
  Ok(held)
 }
 fn same_dir(&self)->bool{
  fs::symlink_metadata(&self.dir).is_ok_and(|m|m.is_dir()&&m.uid()==self.uid&&m.mode()&0o7777==0o700&&Inode::from(&m)==self.dir_id)
 }
 fn current(&self)->bool{
  if !self.same_dir(){return false}
  let Ok(mut f)=OpenOptions::new().read(true).custom_flags(0o400000|0o4000).open(self.dir.join("flv-eld-pcm"))else{return false};
  verified_expected(&mut f,self.uid,FDK_BYTES,FDK_DIGEST,0o700).ok().zip(self.file_id).is_some_and(|(x,y)|x==y)
 }
}
impl Drop for FixedFdk{
 fn drop(&mut self){
  if !self.same_dir(){return}
  let path=self.dir.join("flv-eld-pcm");
  if self.file_id.is_some()&&fs::symlink_metadata(&path).is_ok_and(|m|m.is_file()&&self.file_id==Some(Inode::from(&m))){
   let _=fs::remove_file(path);
  }
  let _=fs::remove_dir(&self.dir);
 }
}
impl VerifiedElf {
 fn open(mode:Mode)->io::Result<Self>{
  #[cfg(debug_assertions)]
  if fixture_bus().is_some(){
   let file=File::open("/usr/bin/python3")?;let identity=Inode::from(&file.metadata()?);
   return Ok(Self{file,identity})
  }
  // No runtime path or digest override. These directories and executable
  // require a future separately reviewed root-owned package.
  // The per-user interactive provider is pinned by digest and does not need
  // the root-owned package directory used by the other modes.
  if mode!=Mode::Interactive{
   for p in ["/","/usr","/usr/libexec","/usr/libexec/apple-native"] {stock_dir(Path::new(p))?;}
  }
  let bin=mode.bin();
  let mut file=OpenOptions::new().read(true).custom_flags(0o400000|0o4000).open(bin.path)?;
  let identity=verified_expected(&mut file,mode.binary_uid(),bin.bytes,bin.digest,0o755)?;
  Ok(Self{file,identity})
 }
 fn command(&self)->Command{
  // Execute the already verified open inode, not a second lookup of ELF.
  Command::new(format!("/proc/self/fd/{}",self.file.as_raw_fd()))
 }
}

#[derive(Clone)]
struct LaunchScope{binding:Binding,shell:String,observer:String,start_by:u64,stop_by:Option<u64>}
fn paths(b:&Binding)->bool{
 let Some(h)=b.adapter.strip_prefix("/org/bluez/hci")else{return false};
 if h.is_empty()||h.len()>10||!h.bytes().all(|x|x.is_ascii_digit()){return false}
 let Some(addr)=b.device.strip_prefix(&format!("{}/dev_",b.adapter))else{return false};
 let mut fields=addr.split('_');
 (0..6).all(|_|fields.next().is_some_and(|a|a.len()==2&&a.bytes().all(|x|x.is_ascii_hexdigit())))&&fields.next().is_none()
}
impl LaunchScope {
 /// The future caller must have separately validated human consent, exact
 /// A3047 model/paired/powered/resolved, no competing provider and current
 /// Shell/Observer unique owners. This constructor adds format/time checks.
 fn from_consent(binding:Binding,shell:String,observer:String,now:u64,mode:Mode)->Option<Self>{
  if binding.epoch==0||!paths(&binding)||![binding.owner.as_str(),shell.as_str(),observer.as_str()].into_iter()
    .all(|s|provider_guard::unique(s)&&s.len()<=35){return None}
  let stop_by=match mode.window(){
   Some(window)=>Some(now.checked_add(window)?),
   None=>None,
  };
  Some(Self{binding,shell,observer,start_by:now.checked_add(START_MS)?,stop_by})
 }
 fn scope_pipe(&self)->Vec<u8>{
  format!("{}\t{}\t{}\n",self.binding.owner,self.binding.adapter,self.binding.device).into_bytes()
 }
 fn unchanged(&self,b:&Binding,now:u64)->bool{
  self.stop_by.is_none_or(|until|now<until)&&self.binding.owner==b.owner&&self.binding.device==b.device&&self.binding.adapter==b.adapter&&b.epoch!=0
 }
}

struct Kernel{unique:String,pid:u32,uid:u32,inode:Inode}
#[derive(Clone,Eq,PartialEq)]
pub(super) struct ManagedPin{pub owner:String,pub pid:u32,pub uid:u32,inode:Inode}
impl ManagedPin {
 pub fn current(&self,bus:P)->bool{
  kernel(bus,self.pid).is_some_and(|k|k.unique==self.owner&&k.uid==self.uid&&k.inode==self.inode)
 }
}
struct ReadbackBinding{owner:String,pid:u32,new_epoch:u64}
struct ManagedChild {
 process:Child,image:Inode,uid:u32,lease:LaunchScope,admitted:Option<ReadbackBinding>,stopped:bool,
}
impl ManagedChild{
 fn spawn(image:&VerifiedElf,lease:LaunchScope,home:&Path,now:u64,mode:Mode,secret:Option<&Secret>)->io::Result<Self>{
  let uid=unsafe{getuid()};
  if uid==0||uid!=unsafe{geteuid()}||now>=lease.start_by||(mode==Mode::Hd)!=secret.is_some(){return Err(denied())}
  #[cfg(debug_assertions)]
  if let Some(bus)=fixture_bus(){
   let mut fixture=image.command();
   let command=fixture.arg(option_env!("AIRPODS_BUILD_TEST_MANAGED_CHILD").unwrap())
    .env_clear().env("DBUS_SESSION_BUS_ADDRESS",bus)
    .env("PLASMAPODS_LAB_SUPERVISED_SCOPE","1").env(mode.bin().marker,"1")
    .env("AIRPODS_FIXTURE_MODE",mode.label()).current_dir(home)
    .stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null());
   if mode==Mode::Ear{command.env("PLASMAPODS_LAB_READBACK_EVENTS","1");}
   if let Some(token)=secret{
    command.env("PLASMAPODS_LAB_HD_CONSENT",token.as_str());
    if let Some(path)=std::env::var_os("AIRPODS_FIXTURE_HD_LOG"){command.env("AIRPODS_FIXTURE_HD_LOG",path);}
   }
   let child=command.spawn()?;
   let mut owned=Self{process:child,image:image.identity,uid,lease,admitted:None,stopped:false};
   let mut pipe=owned.process.stdin.take().ok_or_else(denied)?;
   pipe.write_all(&owned.lease.scope_pipe())?;drop(pipe);return Ok(owned)
  }
  let runtime=PathBuf::from(format!("/run/user/{uid}"));
  let rm=fs::symlink_metadata(&runtime)?;
  let sm=fs::symlink_metadata(runtime.join("bus"))?;
  let hm=fs::symlink_metadata(home)?;
  if rm.uid()!=uid||!rm.is_dir()||rm.mode()&0o777!=0o700||
     sm.uid()!=uid||!sm.file_type().is_socket()||home.parent()!=Some(runtime.as_path())||
     !hm.is_dir()||hm.uid()!=uid||hm.mode()&0o777!=0o700{return Err(denied())}
  // Caller owns freshly isolated home and its removal. Intended route is a
  // fixed endpoint, never a provider/global session specified by environment.
  let mut cmd=image.command();
  cmd.env_clear().env("PATH","/usr/bin:/bin").env("LANG","C.UTF-8").env("LC_ALL","C.UTF-8")
    .env("HOME",home).env("XDG_CONFIG_HOME",home).env("XDG_CACHE_HOME",home)
    .env("XDG_DATA_HOME",home).env("XDG_STATE_HOME",home).env("XDG_RUNTIME_DIR",&runtime)
    .env("DBUS_SYSTEM_BUS_ADDRESS","unix:path=/run/dbus/system_bus_socket")
    .env("DBUS_SESSION_BUS_ADDRESS",format!("unix:path=/run/user/{uid}/bus"))
    .env("PLASMAPODS_LAB_BINDING_CALLER",&lease.observer)
    .env("PLASMAPODS_LAB_SUPERVISED_SCOPE","1").env(mode.bin().marker,"1")
    .current_dir(home).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null());
  if mode==Mode::Interactive {
   if let Some(home)=std::env::var_os("HOME"){
    let path=PathBuf::from(home).join(".local/state/airpods-native/automatic-pair");
    if let Some(peer)=lease.binding.device.rsplit_once("/dev_").map(|(_,x)|x.replace('_',":")){
     if fs::read_to_string(path).ok().is_some_and(|p|p.split_whitespace().nth(1)==Some(&peer)){
      cmd.env("AIRPODS_NATIVE_HD","1");
     }
    }
   }
  }
  if mode==Mode::Ear{cmd.env("PLASMAPODS_LAB_READBACK_EVENTS","1");}
  if let Some(token)=secret{cmd.env("PLASMAPODS_LAB_HD_CONSENT",token.as_str());}
  let daemon_pid=std::process::id() as i32;
  // No allocating/locking in the post-fork closure. No unrelated PID signal.
  unsafe{cmd.pre_exec(move||{
   if prctl(1,9usize,0usize,0usize,0usize)!=0{return Err(io::Error::last_os_error())}
   if getppid()!=daemon_pid{return Err(io::Error::from_raw_os_error(3))}
   Ok(())
  });}
  let child=cmd.spawn()?;
  let mut owned=Self{process:child,image:image.identity,uid,lease,admitted:None,stopped:false};
  // Exactly one bounded line followed by EOF.
  let mut pipe=owned.process.stdin.take().ok_or_else(denied)?;
  pipe.write_all(&owned.lease.scope_pipe())?;
  drop(pipe);
  Ok(owned)
 }
 fn live(&mut self)->bool{!self.stopped&&matches!(self.process.try_wait(),Ok(None))}
 fn eligible(&self,p:&Kernel,b:&Binding,now:u64)->bool{
  !self.stopped&&self.admitted.is_none()&&now<self.lease.start_by&&self.lease.unchanged(b,now)&&
   b.epoch>self.lease.binding.epoch&&p.pid==self.process.id()&&p.uid==self.uid&&p.inode==self.image&&
   provider_guard::unique(&p.unique)
 }
 /// Requires **fresh new** Observer epoch after the existing normal conflict
 /// handler has invalidated all old authorizations. No action ticket survives.
 fn admit(&mut self,bus:P,b:&Binding,now:u64)->bool{
  let proof=if self.live(){kernel(bus,self.process.id())}else{None};
  if let Some(p)=proof.filter(|p|self.eligible(p,b,now)){
   if self.owners(bus,&p.unique)&&self.live(){
    self.admitted=Some(ReadbackBinding{owner:p.unique,pid:p.pid,new_epoch:b.epoch});return true;
   }
  }
  self.terminate();false
 }
 fn owners(&self,bus:P,provider:&str)->bool{
  owner(bus,OBSERVER).as_deref()==Some(&self.lease.observer)&&
    owner(bus,SHELL).as_deref()==Some(&self.lease.shell)&&owner(bus,PROVIDER).as_deref()==Some(provider)
 }
 fn fence(&mut self,bus:P,b:&Binding,now:u64)->bool{
  let proof=if self.live(){kernel(bus,self.process.id())}else{None};
  let ok=self.admitted.as_ref().zip(proof).is_some_and(|(r,p)|self.lease.unchanged(b,now)&&
   r.new_epoch==b.epoch&&r.owner==p.unique&&r.pid==p.pid&&p.uid==self.uid&&p.inode==self.image&&self.owners(bus,&p.unique));
  if !ok{self.terminate();}
  ok
 }
 fn terminate(&mut self){
  self.admitted=None;
  if self.stopped{return}
  self.stopped=true;
  if matches!(self.process.try_wait(),Ok(None)){let _=self.process.kill();}
  let _=self.process.wait();
 }
}
impl Drop for ManagedChild{fn drop(&mut self){self.terminate();}}
fn kernel(bus:P,expected_pid:u32)->Option<Kernel>{
 let unique=owner(bus,PROVIDER)?;
 if !provider_guard::unique(&unique){return None}
 let id=|method|small_call(bus,DBUS,BUS_PATH,DBUS,method,tuple(&[vtext(&unique)]))
  .filter(|v|v.ty("(u)")).and_then(|v|v.child(0)).and_then(u32v);
 let pid=id("GetConnectionUnixProcessID").filter(|&p|p>1);
 #[cfg(debug_assertions)]
 let pid=pid.or_else(||{
  fixture_bus()?;
  small_call(bus,&unique,"/org/airpodsnative/Test","org.airpodsnative.Test","Pid",crate::NONE)
   .filter(|v|v.ty("(u)")).and_then(|v|v.child(0)).and_then(u32v)
 });
 let pid=pid?;
 if pid!=expected_pid{return None}
 let uid=id("GetConnectionUnixUser")?;
 let proc=PathBuf::from(format!("/proc/{pid}"));
 if fs::metadata(&proc).ok()?.uid()!=uid{return None}
 let inode=Inode::from(&fs::metadata(proc.join("exe")).ok()?);
 (owner(bus,PROVIDER).as_deref()==Some(&unique)).then_some(Kernel{unique,pid,uid,inode})
}

#[cfg(test)]mod tests{
 use super::*;
 #[test]
 fn verified_inode_bound_exec_rejects_wrong_digest_and_mode(){
   use std::os::unix::fs::PermissionsExt;
   let dir=std::env::temp_dir().join(format!("airpods-verified-elf-fixture-{}",std::process::id()));
   fs::create_dir(&dir).unwrap();
   let result=std::panic::catch_unwind(|| {
    let path=dir.join("inert-cat");
    fs::copy("/usr/bin/cat",&path).unwrap();
    fs::set_permissions(&path,fs::Permissions::from_mode(0o755)).unwrap();
    let digest=Command::new("/usr/bin/sha256sum").arg(&path).output().unwrap();
    let hash=std::str::from_utf8(&digest.stdout).unwrap().split_whitespace().next().unwrap();
    let mut f=File::open(&path).unwrap();
    let uid=unsafe{getuid()};let size=f.metadata().unwrap().len();
    assert!(verified_expected(&mut f,uid,size,&"0".repeat(64),0o755).is_err());
    f.seek(SeekFrom::Start(0)).unwrap();
    let inode=verified_expected(&mut f,uid,size,hash,0o755).unwrap();
    let exe=VerifiedElf{file:f,identity:inode};
    // A same-path replacement after verification cannot replace the open
    // inode which will be executed.
    fs::rename(&path,dir.join("verified-original")).unwrap();
    fs::copy("/usr/bin/false",&path).unwrap();
    let mut pipe=exe.command().env_clear().stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    pipe.stdin.take().unwrap().write_all(b"inert fixture\n").unwrap();
    let got=pipe.wait_with_output().unwrap();
    assert!(got.status.success());
    assert_eq!(got.stdout,b"inert fixture\n");
    fs::set_permissions(&path,fs::Permissions::from_mode(0o775)).unwrap();
    let mut other=File::open(&path).unwrap();let len=other.metadata().unwrap().len();
    assert!(verified_expected(&mut other,uid,len,hash,0o755).is_err());
   });
   fs::remove_dir_all(dir).unwrap();result.unwrap();
 }
 #[test]
 fn private_bus_missing_pid(){
   if std::env::var("AIRPODS_TEST_MANAGED_PRIVATE_TCP").as_deref()!=Ok("1"){return}
   assert!(std::env::var("DBUS_SESSION_BUS_ADDRESS").unwrap().starts_with("nonce-tcp:host=127.0.0.1,"));
   let bus=unsafe{crate::g_bus_get_sync(2,crate::NONE,std::ptr::null_mut())};
   let claimant=owner(bus,PROVIDER).expect("private fixture claimant");
   assert!(kernel(bus,std::process::id()).is_none(),"Linux bus transport lacks authenticated kernel PID");
   assert_eq!(owner(bus,PROVIDER).as_deref(),Some(claimant.as_str()),"unrelated service untouched");
 }
 #[test]
 fn ordinary_and_ear_children_have_thirty_minute_cap(){
  let b=Binding{epoch:7,owner:":1.3".into(),adapter:"/org/bluez/hci0".into(),
   device:"/org/bluez/hci0/dev_00_11_22_33_44_55".into()};
  let scope=|m|LaunchScope::from_consent(b.clone(),":1.4".into(),":1.5".into(),100,m).unwrap();
  assert_eq!(scope(Mode::Ear).stop_by,Some(1_800_100));
  assert_eq!(scope(Mode::Events).stop_by,Some(1_800_100));
  let interactive=scope(Mode::Interactive);
  assert_eq!(interactive.stop_by,None);
  assert!(interactive.unchanged(&b,1_800_100));
  let mut foreign=b.clone();
  foreign.owner=":1.9".into();
  assert!(!interactive.unchanged(&foreign,1_800_100));
  assert_eq!(scope(Mode::Hd).stop_by,Some(95_100));
  assert!(scope(Mode::Ear).unchanged(&b,60_000));
  assert!(!scope(Mode::Ear).unchanged(&b,1_800_100));
 }
 #[test]
 fn owned_child_and_transition_fences(){
  // Actual inert child; injectable fixture is confined to this cfg(test)
  // module, and is never consulted by the production ELF or identity code.
  let child=Command::new("/usr/bin/cat").stdin(Stdio::piped()).stdout(Stdio::null()).spawn().unwrap();
  let uid=unsafe{getuid()};
  let identity=Inode::from(&fs::metadata("/usr/bin/cat").unwrap());
  let pid=child.id();
  let original=Binding{epoch:7,owner:":1.3".into(),adapter:"/org/bluez/hci0".into(),
   device:"/org/bluez/hci0/dev_00_11_22_33_44_55".into()};
  let l=LaunchScope::from_consent(original.clone(),":1.4".into(),":1.5".into(),100,Mode::Interactive).unwrap();
  assert_eq!(l.scope_pipe(),b":1.3\t/org/bluez/hci0\t/org/bluez/hci0/dev_00_11_22_33_44_55\n");
  let mut child=ManagedChild{process:child,image:identity,uid,lease:l,admitted:None,stopped:false};
  assert!(child.live());
  let mut p=Kernel{unique:":1.7".into(),pid,uid,inode:identity};
  assert!(!child.eligible(&p,&original,120));
  let mut rebound=original.clone();rebound.epoch=8;
  assert!(child.eligible(&p,&rebound,120));
  p.pid+=1;assert!(!child.eligible(&p,&rebound,120));p.pid-=1;
  p.uid+=1;assert!(!child.eligible(&p,&rebound,120));p.uid-=1;
  p.inode=Inode(0,0);assert!(!child.eligible(&p,&rebound,120));p.inode=identity;
  assert!(!child.eligible(&p,&rebound,3100));
  rebound.owner=":1.9".into();assert!(!child.eligible(&p,&rebound,120));
  child.terminate();child.terminate();assert!(!child.live());
 }
}

use crate::{State,ProviderState,V,g_variant_new_boolean,c};
pub const XML:&str=r#"<method name="PrepareManagedProvider"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="out"/></method><method name="ConfirmManagedProvider"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="b" direction="out"/></method><method name="ConfirmManagedProviderFamily"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="b" direction="out"/></method><method name="StopManagedProvider"><arg type="b" direction="out"/></method>"#;
#[derive(Default)]
pub struct Managed{pub enabled:bool,pub mode:Mode,stop_reason:Option<StopReason>,other_watched:bool,offer:Option<Offer>,run:Option<Run>,deadline:u32,refresh_timer:u32,paused:bool,retry_after:u64}
#[derive(Clone,Copy)]
enum StopReason { SessionExpired, StartupTimeout, ConfirmationExpired, BluetoothScope, ProviderConflict, User, ScopeEnded }
impl StopReason {
 fn label(self)->&'static str{match self{
  Self::SessionExpired=>"session-expired",Self::StartupTimeout=>"startup-timeout",Self::ConfirmationExpired=>"confirmation-expired",
  Self::BluetoothScope=>"bluetooth-scope-changed",Self::ProviderConflict=>"provider-conflict",Self::User=>"stopped-by-user",Self::ScopeEnded=>"scope-ended",
 }}
}
impl Managed{
 pub fn blocks_manual(&self)->bool {
  self.run.is_some()||self.offer.as_ref().is_some_and(|o|now()<o.until)
 }
}
const FAMILY_ACK:&str="I CONFIRM THIS EXACT CONNECTED PAIR IS MY AIRPODS PRO 2 MODEL A3047";
struct Offer{family:bool,scope:LaunchScope,radio:String,adapter:String,challenge:String,until:u64}
struct Run{family:bool,child:ManagedChild,fdk:Option<FixedFdk>,secret:Option<Secret>,radio:String,_home:Home,expected:Option<String>,rotating:bool,blank_remaining:bool}
struct Home(PathBuf,Inode);
impl Drop for Home{fn drop(&mut self){
 if fs::symlink_metadata(&self.0).is_ok_and(|m|m.is_dir()&&Inode::from(&m)==self.1){let _=fs::remove_dir_all(&self.0);}
}}
impl Home{fn new()->io::Result<Self>{
 let uid=unsafe{getuid()};
 let runtime=PathBuf::from(format!("/run/user/{uid}"));
 #[cfg(debug_assertions)]
 let runtime=fixture_bus().and_then(|_|std::env::var_os("AIRPODS_FIXTURE_MANAGED_HOME"))
  .map(PathBuf::from).unwrap_or(runtime);
 let meta=fs::symlink_metadata(&runtime)?;
 if !meta.is_dir()||meta.uid()!=uid||meta.mode()&0o777!=0o700{return Err(denied())}
 let nonce=crate::proposal_review::ticket().ok_or_else(denied)?;
 let path=runtime.join(format!("airpods-managed-{nonce}"));
 fs::DirBuilder::new().mode(0o700).create(&path)?;
 let stat=fs::symlink_metadata(&path)?;
 Ok(Self(path,Inode::from(&stat)))
}}
fn now()->u64{crate::proposal_review::now().unwrap_or(u64::MAX)}
fn ready_path(mode:Mode)->bool{
 if mode==Mode::Hd&&!FixedFdk::ready(){return false}
 #[cfg(debug_assertions)]
 if fixture_bus().is_some(){return true}
 let bin=mode.bin();
 fs::symlink_metadata(bin.path).is_ok_and(|m|m.file_type().is_file()&&m.uid()==mode.binary_uid()&&m.len()==bin.bytes&&m.mode()&0o7777==0o0755)
}
pub(super) fn competing_clear(s:&State)->bool{
 if !s.managed.other_watched{return false}
 small_call(s.user,DBUS,BUS_PATH,DBUS,"ListNames",crate::NONE).filter(|v|v.ty("(as)"))
  .and_then(|v|v.child(0)).is_some_and(|v|v.count()<=4096&&(0..v.count()).all(|i|
    v.child(i).and_then(|x|x.text("s")).is_some_and(|n|!OTHER.contains(&n.as_str()))))
}
pub(super) unsafe fn watch(s:&mut State,data:P) {
 if !s.managed.enabled&&!s.hd.enabled{return}
 if s.managed.enabled&&s.managed.mode==Mode::Interactive&&std::env::var("AIRPODS_AUTO_PAIR").as_deref()==Ok("1"){
  crate::g_timeout_add(3000,background,data);
 }
 s.managed.other_watched=OTHER.iter().all(|name|crate::g_dbus_connection_signal_subscribe(s.user,c(DBUS).as_ptr(),
  c(DBUS).as_ptr(),c("NameOwnerChanged").as_ptr(),c(BUS_PATH).as_ptr(),c(name).as_ptr(),0,other_edge,data,crate::NONE)!=0);
}
unsafe extern "C" fn other_edge(_:P,_:crate::S,_:crate::S,_:crate::S,_:crate::S,args:P,data:P){
 let s=&mut *data.cast::<State>();
 let v=V::new(args).map(std::mem::ManuallyDrop::new);
 if v.as_ref().filter(|v|v.ty("(sss)")).and_then(|v|v.child(0)).and_then(|v|v.text("s")).is_some_and(|n|OTHER.contains(&n.as_str())){
  if s.managed.enabled{
   stop_for(s,StopReason::ProviderConflict);crate::emit_handoff(s);
  }else if s.hd.enabled&&v.and_then(|v|v.child(2)).and_then(|v|v.text("s")).is_some_and(|name|!name.is_empty()){
   // Same competing-provider names as managed mode. Consume any pending
   // standalone authority, stopping only the previously pinned owned scope.
   crate::hd_trial::revoke(s,true);crate::emit_handoff(s);
  }
 }
}
fn address(v:&V)->Option<String>{
 let val=v.field("Address","s")?;
 if val.len()!=17||val.split(':').count()!=6||!val.split(':').all(|f|f.len()==2&&f.bytes().all(|c|c.is_ascii_hexdigit()))||
 val=="00:00:00:00:00:00"{return None}
 Some(val.to_ascii_uppercase())
}
fn ordinary_family(mode:Mode,modalias:&str,model_missing:bool)->bool{
 matches!(mode,Mode::Interactive|Mode::Events)&&model_missing&&modalias.len()==25&&
 modalias.get(..21).is_some_and(|p|p.eq_ignore_ascii_case("bluetooth:v004cp2024d")||p.eq_ignore_ascii_case("bluetooth:v004cp2027d"))&&
 modalias.as_bytes()[21..].iter().all(u8::is_ascii_hexdigit)
}
fn exact(s:&State,b:&Binding,family:bool)->Option<String>{
 if s.sleeping||owner(s.bluez,"org.bluez").as_deref()!=Some(&b.owner){return None}
 let r=small_call(s.bluez,&b.owner,"/","org.freedesktop.DBus.ObjectManager","GetManagedObjects",crate::NONE)
  .filter(|v|v.ty("(a{oa{sa{sv}}})")).and_then(|v|v.child(0)).filter(|r|r.count()<=4096)?;
 let mut accessories=0;
 let mut device=None;
 let mut adapter=None;
 for idx in 0..r.count(){
  let row=r.child(idx)?;
  let path=row.child(0)?.text("o")?;
  let values=row.child(1)?;
  if path==b.adapter{
   if adapter.is_some(){return None}
   adapter=Some(values.get("org.bluez.Adapter1")?);
  }
  let Some(d)=values.get("org.bluez.Device1")else{continue};
  if !d.truth("Connected"){continue}
  let uuids=d.get("UUIDs").filter(|v|v.ty("as")&&(1..=128).contains(&v.count()))?;
  let candidate=(0..uuids.count()).any(|i|uuids.child(i).and_then(|x|x.text("s")).is_some_and(|v|v.eq_ignore_ascii_case(AACP)));
  if !candidate{continue}
  accessories+=1;
  if path!=b.device||accessories!=1{return None}
  device=Some(d);
 }
 let d=device?;let a=adapter?;
 let radio=address(&a)?;let peer=address(&d)?;
 let blocked=d.get("Blocked")?;
 let powered=a.truth("Powered")&&a.get("PowerState").is_none_or(|v|v.text("s").as_deref()==Some("on"));
 (powered&&radio!=peer&&b.device==format!("{}/dev_{}",b.adapter,peer.replace(':',"_"))&&
 d.field("Adapter","o").as_deref()==Some(&b.adapter)&&d.truth("Paired")&&d.truth("ServicesResolved")&&
 blocked.ty("b")&&unsafe{crate::g_variant_get_boolean(blocked.0)==0}&&
 (if family{ordinary_family(s.managed.mode,&d.field("Modalias","s").unwrap_or_default(),
    crate::device_information::no_model_evidence(&r,&b.device))}
  else if s.managed.mode==Mode::Hd{crate::device_information::is_a3047_9b47(&r,&b.device)}
  else{crate::device_information::is_a3047(&r,&b.device)})&&owner(s.bluez,"org.bluez").as_deref()==Some(&b.owner)).then_some(radio)
}
fn binding(s:&State,epoch:&str,adapter:&str,family:bool)->Option<(Binding,String)>{
 let b=s.local.binding().filter(|b|s.handoff.epoch()==Some(b.epoch)&&b.epoch.to_string()==epoch)?;
 if s.provider!=ProviderState::Clear||!s.provider_watched||!competing_clear(s)||
  provider_guard::probe(s.user)!=ProviderState::Clear||!adapter_match(b,adapter){return None}
 Some((b.clone(),exact(s,b,family)?))
}
fn adapter_match(b:&Binding,adapter:&str)->bool{
 #[cfg(debug_assertions)]
 if fixture_bus().is_some(){return b.adapter=="/org/bluez/hci900"&&adapter=="0b05:17cb"}
 crate::usb(&b.adapter).as_deref()==Some(adapter)
}
fn exact_caller(bus:P,sender:&str,observer:&str)->bool{
 owner(bus,SHELL).as_deref()==Some(sender)&&owner(bus,OBSERVER).as_deref()==Some(observer)
}
pub fn status(s:&State)->String{
 let state=match s.managed.run.as_ref(){
  Some(r) if r.child.admitted.is_some()=>"managed",
  Some(_)=>"starting",
  None if s.managed.offer.is_some()=>"confirmation-required",
  None if ready_path(s.managed.mode)&&s.provider_watched&&s.provider==ProviderState::Clear=>"off",
  _=>"unavailable",
 };
 let family=matches!(s.managed.mode,Mode::Interactive|Mode::Events)&&matches!(state,"off"|"confirmation-required")&&
  s.local.binding().is_some_and(|b|s.handoff.epoch()==Some(b.epoch)&&exact(s,b,true).is_some());
 let reason=s.managed.stop_reason.map(|r|format!(r#","stop_reason":"{}""#,r.label())).unwrap_or_default();
 format!(r#"{{"state":"{state}","mode":"{}","family_attestation_eligible":{family}{reason}}}"#,s.managed.mode.label())
}
fn reply(inv:P,b:bool){unsafe{crate::g_dbus_method_invocation_return_value(inv,tuple(&[g_variant_new_boolean(i32::from(b))]));}}
fn challenge(inv:P,s:&str){unsafe{crate::g_dbus_method_invocation_return_value(inv,tuple(&[vtext(s)]));}}
fn launch(s:&mut State,current:Binding,radio:String,family:bool,shell:String,observer:String,until:u64)->Option<Run>{
  let sender=shell.as_str();
  if s.managed.mode==Mode::Hd&&!crate::provider_graph::sample_hd(s.user,&current,until,None){return None}
  let home=Home::new().ok()?;
  let image=VerifiedElf::open(s.managed.mode).ok()?;
  if s.connect.blocks_managed()||s.readback.ear.write_pending()||(s.hd.enabled&&s.managed.mode!=Mode::Hd)||now()>=until||exact(s,&current,family).as_ref()!=Some(&radio)||!competing_clear(s)||!exact_caller(s.user,sender,&observer)||
   provider_guard::probe(s.user)!=ProviderState::Clear{return None}
  let n=now();let lease=LaunchScope::from_consent(current,shell.clone(),observer,n,s.managed.mode)?;
  let (fdk,secret)=if s.managed.mode==Mode::Hd{
   (Some(FixedFdk::stage(home.0.parent()?).ok()?),Some(Secret::make()?))
  }else{(None,None)};
  if now()>=lease.start_by||!exact_caller(s.user,sender,&lease.observer)||!competing_clear(s)||
    provider_guard::probe(s.user)!=ProviderState::Clear||exact(s,&lease.binding,family).as_ref()!=Some(&radio){return None}
  let child=ManagedChild::spawn(&image,lease,&home.0,now(),s.managed.mode,secret.as_ref()).ok()?;
  Some(Run{family,child,fdk,secret,radio,_home:home,expected:None,rotating:false,blank_remaining:false})
}

fn automatic_run(s:&mut State)->Option<Run>{
 if s.sleeping||s.managed.run.is_some()||s.managed.offer.is_some()||s.connect.blocks_managed()||s.readback.ear.write_pending(){return None}
 let epoch=s.local.binding()?.epoch.to_string();
 let (current,radio,family)=[false,true].into_iter().find_map(|family|{
  binding(s,&epoch,"0b05:17cb",family).map(|(b,r)|(b,r,family))
 })?;
 let peer=current.device.rsplit_once("/dev_")?.1.replace('_',":");
 let path=PathBuf::from(std::env::var_os("HOME")?).join(".local/state/airpods-native/automatic-pair");
 if fs::read_to_string(path).ok()?!=format!("{radio} {peer}"){return None}
 let shell=owner(s.user,SHELL)?;
 let observer=own_unique(s.user)?;
 launch(s,current,radio,family,shell,observer,now().checked_add(3000)?)
}

unsafe extern "C" fn background(data:P)->i32{
 let s=&mut *data.cast::<State>();
 if s.local.binding().is_none(){s.managed.paused=false;}
 if !s.managed.paused&&now()>=s.managed.retry_after&&s.managed.run.is_none(){
  if let Some(run)=automatic_run(s){
   s.managed.run=Some(run);
   s.managed.stop_reason=None;
   s.managed.retry_after=now().saturating_add(15000);
   schedule(s,data);
   crate::emit_handoff(s);
  }
 }
 1
}
pub unsafe fn dispatch(s:&mut State,method:&[u8],sender:Option<&str>,args:P,inv:P,data:P){
 let Some(sender)=sender.filter(|&x|owner(s.user,SHELL).as_deref()==Some(x))else{
  crate::g_dbus_method_invocation_return_dbus_error(inv,c("org.freedesktop.DBus.Error.AccessDenied").as_ptr(),
   c("Current GNOME Shell owner required").as_ptr());return
 };
 if method==b"StopManagedProvider"{s.managed.paused=true;if stop_for(s,StopReason::User){crate::emit_handoff(s)}reply(inv,true);return}
 let get=|i|V::new(crate::g_variant_get_child_value(args,i)).and_then(|v|v.text("s"));
 let pair=get(0).zip(get(1));
 let own=own_unique(s.user).filter(|name|exact_caller(s.user,sender,name));
 if method==b"PrepareManagedProvider"{
  let offer=pair.zip(own).and_then(|((adapter,epoch),obs)|{
   if s.connect.blocks_managed()||s.readback.ear.write_pending()||(s.hd.enabled&&s.managed.mode!=Mode::Hd)||!ready_path(s.managed.mode)||s.managed.run.is_some()||s.managed.offer.as_ref().is_some_and(|o|now()<o.until){return None}
   let ((b,radio),family)=binding(s,&epoch,&adapter,false).map(|x|(x,false))
    .or_else(||binding(s,&epoch,&adapter,true).map(|x|(x,true)))?;
   let n=now();Some(Offer{family,scope:LaunchScope::from_consent(b,sender.into(),obs,n,s.managed.mode)?,radio,adapter,
      challenge:crate::proposal_review::ticket()?,until:n.checked_add(15_000)?})
  });
  let token=offer.as_ref().map(|o|o.challenge.clone()).unwrap_or_default();
  if offer.is_some(){s.managed.stop_reason=None;s.managed.offer=offer;schedule(s,data);crate::emit_handoff(s);}
  challenge(inv,&token);return
 }
 let run=(||{
  if s.connect.blocks_managed()||s.readback.ear.write_pending()||(s.hd.enabled&&s.managed.mode!=Mode::Hd){return None}
  let (a,e)=pair?;
  let o=s.managed.offer.as_ref().filter(|o| now()<o.until&&o.scope.shell==sender&&Some(&o.scope.observer)==own.as_ref()&&
   o.adapter==a&&get(2).as_deref()==Some(&o.challenge)&&s.managed.run.is_none())?;
  let family=o.family;
  if family!=(method==b"ConfirmManagedProviderFamily")||
    (family&&get(3).as_deref()!=Some(FAMILY_ACK)){return None}
  let (current,radio)=binding(s,&e,&a,family).filter(|(b,r)|b==&o.scope.binding&&r==&o.radio)?;
  let o=s.managed.offer.take()?;
  launch(s,current,radio,family,o.scope.shell,o.scope.observer,o.until)
 })();
 let ok=run.is_some();
 if ok{s.managed.paused=false;s.managed.run=run;}
 schedule(s,data);crate::emit_handoff(s);reply(inv,ok);
}
#[link(name="libgio-2.0.so.0",kind="dylib",modifiers="+verbatim")]
extern "C"{fn g_dbus_connection_get_unique_name(bus:P)->crate::S;}
fn own_unique(bus:P)->Option<String>{
 if bus.is_null(){return None}
 let p=unsafe{g_dbus_connection_get_unique_name(bus)};
 (!p.is_null()).then(||unsafe{std::ffi::CStr::from_ptr(p)}.to_str().ok().map(str::to_owned)).flatten()
}
pub unsafe fn stop(s:&mut State)->bool{stop_for(s,StopReason::ScopeEnded)}
unsafe fn stop_for(s:&mut State,reason:StopReason)->bool{
 if !s.managed.enabled{return false}
 if s.managed.deadline!=0{crate::g_source_remove(s.managed.deadline);s.managed.deadline=0;}
 if s.managed.refresh_timer!=0{
  crate::g_source_remove(s.managed.refresh_timer);
  s.managed.refresh_timer=0;
 }
 let changed=s.managed.offer.take().is_some()|s.managed.run.is_some();
 if changed{s.managed.stop_reason=Some(reason);}
 if s.managed.mode==Mode::Hd{crate::hd_trial::revoke(s,true);}
 drop(s.managed.run.take());
 s.readback.set_managed_pin(None);s.readback.clear();
 changed
}
unsafe fn schedule(s:&mut State,data:P){
 if s.managed.deadline!=0{crate::g_source_remove(s.managed.deadline);s.managed.deadline=0;}
 let until=match s.managed.run.as_ref(){
  Some(r) if r.child.admitted.is_some()=>r.child.lease.stop_by,
  Some(r)=>Some(r.child.lease.start_by),
  None=>s.managed.offer.as_ref().map(|o|o.until),
 };
 let Some(until)=until else{return};
 s.managed.deadline=crate::g_timeout_add((until.saturating_sub(now()).clamp(1,1_800_000)) as u32,expired,data);
}
unsafe extern "C" fn expired(data:P)->i32{
 let s=&mut *data.cast::<State>();s.managed.deadline=0;
 let reason=match s.managed.run.as_ref(){
  Some(r) if r.child.admitted.is_some()=>StopReason::SessionExpired,
  Some(_)=>StopReason::StartupTimeout,
  None=>StopReason::ConfirmationExpired,
 };
 if stop_for(s,reason){crate::emit_handoff(s)}0
}
pub unsafe fn provider_edge(s:&mut State,old:&str,new:&str){
 if !s.managed.enabled{return}
 let Some(r)=s.managed.run.as_mut()else{s.managed.offer=None;return};
 let match_child=old.is_empty()&&!new.is_empty()&&r.expected.is_none()&&r.child.live()&&now()<r.child.lease.start_by&&
  kernel(s.user,r.child.process.id()).is_some_and(|p|p.unique==new&&p.uid==r.child.uid&&p.inode==r.child.image)&&
  exact_caller(s.user,&r.child.lease.shell,&r.child.lease.observer);
 if match_child{r.expected=Some(new.into());r.rotating=true;r.blank_remaining=true;}else{stop(s);}
 // main still runs the normal handler and rotates the Observer epoch.
}
pub(super) fn hd_scope(s:&State,b:&Binding)->Option<u64>{
 if !s.managed.enabled||s.managed.mode!=Mode::Hd||!competing_clear(s){return None}
 let r=s.managed.run.as_ref()?;
 let a=r.child.admitted.as_ref()?;
 (a.new_epoch==b.epoch&&r.child.lease.unchanged(b,now())&&r.fdk.as_ref().is_some_and(FixedFdk::current))
  .then_some(r.child.lease.stop_by?)
}
pub(super) fn ear_deadline(s:&State)->Option<u64>{
 if !s.managed.enabled||s.managed.mode!=Mode::Ear{return None}
 let r=s.managed.run.as_ref()?;
 r.child.admitted.as_ref()?;
 r.child.lease.stop_by
}
pub unsafe fn post_snapshot(s:&mut State,data:P)->bool{
 if !s.managed.enabled{return false}
 let Some(r)=s.managed.run.as_ref()else{return false};
 let current=s.local.binding().filter(|b|s.handoff.epoch()==Some(b.epoch)).cloned();
 if current.is_none()&&r.rotating&&r.blank_remaining{
  s.managed.run.as_mut().unwrap().blank_remaining=false;return false
 }
 let Some(b)=current.filter(|b|r.child.lease.unchanged(b,now()))else{return stop(s)};
 if r.expected.is_none(){
  return if !s.sleeping&&b==r.child.lease.binding{false}else{stop(s)};
 }
 if exact(s,&b,r.family).as_ref()!=Some(&r.radio)||!competing_clear(s){return stop(s)}
 let r=s.managed.run.as_mut().unwrap();
 if r.child.admitted.is_some(){
  if s.managed.mode==Mode::Hd&&!r.fdk.as_ref().is_some_and(FixedFdk::current){return stop(s)}
  if !r.child.fence(s.user,&b,now()){return stop(s)}return false
 }
 if !r.rotating||!r.child.admit(s.user,&b,now()){return stop(s)}
 let proven=r.child.admitted.as_ref().unwrap();
 if r.expected.as_deref()!=Some(proven.owner.as_str()){return stop(s)}
 r.rotating=false;
 let pin=ManagedPin{owner:proven.owner.clone(),pid:proven.pid,uid:r.child.uid,inode:r.child.image};
 if s.managed.mode==Mode::Hd{
  let (Some(secret),true)=(r.secret.take(),r.fdk.as_ref().is_some_and(FixedFdk::current))else{return stop(s)};
  if !crate::hd_trial::install_managed(s,pin,secret.0,&b,data){return stop(s)}
 }else{
  s.readback.set_managed_pin(Some(pin));
  if s.managed.mode==Mode::Interactive{
   let caller=r.child.lease.shell.clone();
   crate::provider_readback::refresh_interactive(s,&caller,data);
   s.managed.refresh_timer=crate::g_timeout_add(750,refresh_interactive,data);
  }
 }
 schedule(s,data);true
}
unsafe extern "C" fn refresh_interactive(data:P)->i32{
 let s=&mut *data.cast::<State>();
 let Some(run)=s.managed.run.as_ref()else{s.managed.refresh_timer=0;return 0};
 let caller=run.child.lease.shell.clone();
 crate::provider_readback::refresh_interactive(s,&caller,data);
 1
}

pub unsafe fn bluez_edge(s:&mut State,member:&[u8],path:Option<&str>,args:P){
 if !s.managed.enabled||s.managed.offer.is_none()&&s.managed.run.is_none(){return}
 let Some(b)=s.managed.run.as_ref().map(|r|&r.child.lease.binding).or_else(||s.managed.offer.as_ref().map(|o|&o.scope.binding))else{return};
 let get=|i|V::new(crate::g_variant_get_child_value(args,i));
 let exact_path=|p:&str|p==b.device||p==b.adapter||p.starts_with(&format!("{}/",b.device));
 let invalidate=match member{
  b"NameOwnerChanged"=>true,
  b"InterfacesRemoved"=>get(0).and_then(|v|v.text("o")).is_some_and(|p|exact_path(&p)),
  b"PropertiesChanged" if path.is_some_and(exact_path)=>{
   let critical=["Connected","Paired","ServicesResolved","Blocked","Powered","Address","Adapter","Value","UUID","UUIDs","Service","PowerState","Modalias"];
   let keys=get(1);let invalid=get(2);
   critical.iter().any(|key|keys.as_ref().is_some_and(|m|m.get(key).is_some())||
    invalid.as_ref().is_some_and(|v|(0..v.count()).any(|i|v.child(i).and_then(|x|x.text("s")).as_deref()==Some(*key))))
  }
  _=>false
 };
 if invalidate&&stop_for(s,StopReason::BluetoothScope){crate::emit_handoff(s)}
}

#[test]
fn family_attestation_is_ordinary_only_and_exact() {
 let id="bluetooth:v004Cp2024d242F";
 for m in [Mode::Interactive,Mode::Events] {
  assert!(ordinary_family(m,id,true));
  assert!(!ordinary_family(m,id,false));
  for wrong in ["usb:v004Cp2024d242F","bluetooth:v004Cp2023d242F","bluetooth:v004Cp2024d242Z","bluetooth:v004Cp2024d242F0"] {
   assert!(!ordinary_family(m,wrong,true));
  }
 }
 for m in [Mode::Ear,Mode::Hd] {assert!(!ordinary_family(m,id,true));}
}

#[test]
fn duration_only_changes_ordinary_policy(){
 assert_eq!(Mode::Interactive.window(),None);
 assert_eq!(Mode::Events.window(),Some(1_800_000));
 assert_eq!(Mode::Ear.window(),Some(1_800_000));
 assert_eq!(Mode::Hd.window(),Some(95_000));
 assert_eq!(START_MS,3000);
}
