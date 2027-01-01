//! Explicit opt-in, read-only view of separate same-UID advisory.
use crate::{c,emit_handoff,State,P,S};
use airpods_phone_advisory_guard::{deadline_of_verified_snapshot,FreshAdvisory,Advisory};
use std::{fs::{File,OpenOptions},io::{self,Read,Write},os::fd::{AsRawFd,FromRawFd},os::unix::fs::{MetadataExt,OpenOptionsExt}};
const DIR:&str="airpods-native-phone-advisory";
const RECORD:&str="state.json";
const GRANT:&str="review-v2.grant";
const RECEIPT:&str="review-v2.receipt";
const NOTICE_GRANT:&str="notice-v3.grant";
const NOTICE_RECEIPT:&str="notice-v3.receipt";
const RETURN_GRANT:&str="return-v4.grant";
const RETURN_RECEIPT:&str="return-v4.receipt";
const LIMIT:usize=2048;
const NONBLOCK:i32=0x800;
const DIRECTORY:i32=0x10000;
const NOFOLLOW:i32=0x20000;
const CLOEXEC:i32=0x80000;
const O_PATH:i32=0x200000;
const IN_SCOPE:u32=0x00000fcc; // ATTRIB/close-write/create/delete/move, incl directory self
const IN_SELF:u32=0x00000c00;
const IN_UNMOUNT:u32=0x00002000;
const IN_OVERFLOW:u32=0x00004000;
const IN_IGNORED:u32=0x00008000;

#[repr(C)]
struct Timespec{sec:std::ffi::c_long,nsec:std::ffi::c_long}
#[repr(C)]
struct Itimerspec{interval:Timespec,value:Timespec}
extern "C"{
 fn getuid()->u32;
 fn mkdirat(fd:i32,path:S,mode:u32)->i32;
 fn unlinkat(fd:i32,path:S,flags:i32)->i32;
 fn renameat(from:i32,name:S,to:i32,target:S)->i32;
 fn openat(fd:i32,path:S,flags:i32,...)->i32;
 fn inotify_init1(flags:i32)->i32;
 fn inotify_add_watch(fd:i32,path:S,mask:u32)->i32;
 fn inotify_rm_watch(fd:i32,wd:i32)->i32;
 fn timerfd_create(clock:i32,flags:i32)->i32;
 fn timerfd_settime(fd:i32,flags:i32,timer:*const Itimerspec,old:*mut Itimerspec)->i32;
}
#[link(name="libglib-2.0.so.0",kind="dylib",modifiers="+verbatim")]
extern "C"{
 fn g_unix_fd_add(fd:i32,flags:i32,cb:unsafe extern "C" fn(i32,i32,P)->i32,data:P)->u32;
}

#[derive(Default)]
pub struct PhoneWatch{watch:Option<Watch>,pending:Option<FreshAdvisory>,receipt:Option<Receipt>}
struct Watch{
 uid:u32,runtime:File,watches:File,timer:File,root_mark:i32,
 inbox:Option<(u64,u64,i32)>,disabled:bool,
}
fn from_fd(fd:i32)->io::Result<File>{
 if fd<0{Err(io::Error::last_os_error())}else{Ok(unsafe{File::from_raw_fd(fd)})}
}
fn child(dir:&File,name:&str,flags:i32)->io::Result<File>{
 from_fd(unsafe{openat(dir.as_raw_fd(),c(name).as_ptr(),NOFOLLOW|CLOEXEC|NONBLOCK|flags)})
}
fn check_dir(d:&File,uid:u32)->io::Result<(u64,u64)>{
 let info=d.metadata()?;
 if !info.is_dir()||info.uid()!=uid||info.mode()&0o077!=0{return Err(io::ErrorKind::PermissionDenied.into())}
 Ok((info.dev(),info.ino()))
}
fn check_file(f:&File,uid:u32)->io::Result<std::fs::Metadata>{
 let info=f.metadata()?;
 if !info.is_file()||info.uid()!=uid||info.mode()&0o077!=0||info.nlink()!=1||info.len()>LIMIT as u64{
  return Err(io::ErrorKind::PermissionDenied.into())
 }
 Ok(info)
}
fn version(m:&std::fs::Metadata)->(u64,u64,u64,i64,i64,i64,i64){
 (m.dev(),m.ino(),m.len(),m.mtime(),m.mtime_nsec(),m.ctime(),m.ctime_nsec())
}
fn open_pinned(handle:&File)->io::Result<File>{File::open(format!("/proc/self/fd/{}",handle.as_raw_fd()))}
fn bounded_file(dir:&File,uid:u32,name:&str)->Option<Vec<u8>>{
 // O_PATH verifies type/owner before any readable open; never opens a
 // symlink, device, pipe or foreign file for reading.
 let h=child(dir,name,O_PATH).ok()?;
 let before=check_file(&h,uid).ok()?;
 let mut file=open_pinned(&h).ok()?;
 let mut bytes=Vec::new();
 (&mut file).take((LIMIT+1) as u64).read_to_end(&mut bytes).ok()?;
 if bytes.len()>LIMIT{return None}
 let current=child(dir,name,O_PATH).ok()?;
 if version(&check_file(&current,uid).ok()?)!=version(&before){return None}
 Some(bytes)
}
fn mark(w:&File,d:&File)->io::Result<i32>{
 let path=format!("/proc/self/fd/{}",d.as_raw_fd());
 let id=unsafe{inotify_add_watch(w.as_raw_fd(),c(&path).as_ptr(),IN_SCOPE)};
 if id<0{Err(io::Error::last_os_error())}else{Ok(id)}
}
fn runtime(uid:u32)->io::Result<File>{
  let runtime=match option_env!("AIRPODS_BUILD_TEST_ADVISORY_RUNTIME"){
   Some(path) if cfg!(debug_assertions)=>path.to_owned(),
   _=>format!("/run/user/{uid}"),
  };
  let root=OpenOptions::new().read(true).custom_flags(DIRECTORY|NOFOLLOW|CLOEXEC).open(runtime)?;
  check_dir(&root,uid)?;
  Ok(root)
}
impl Watch{
 fn new()->io::Result<Self>{
  let uid=unsafe{getuid()};
  let root=runtime(uid)?;
  let watches=from_fd(unsafe{inotify_init1(NONBLOCK|CLOEXEC)})?;
  let timer=from_fd(unsafe{timerfd_create(7,NONBLOCK|CLOEXEC)})?; // Linux CLOCK_BOOTTIME
  let root_mark=mark(&watches,&root)?;
  Ok(Self{uid,runtime:root,watches,timer,root_mark,inbox:None,disabled:false})
 }
 fn unwatch_inbox(&mut self){
  if let Some((_,_,id))=self.inbox.take(){unsafe{inotify_rm_watch(self.watches.as_raw_fd(),id);}}
 }
 fn read(&mut self,linked:bool)->io::Result<(Option<FreshAdvisory>,Option<Receipt>)>{
  check_dir(&self.runtime,self.uid)?;
  let (file,(dev,ino))=match child(&self.runtime,DIR,DIRECTORY).and_then(|f|check_dir(&f,self.uid).map(|id|(f,id))){
   Ok(scoped)=>scoped,
   Err(_)=>{self.unwatch_inbox();return Ok((None,None))}
  };
  if !self.inbox.is_some_and(|(d,i,_)|d==dev&&i==ino){
   self.unwatch_inbox();
   self.inbox=Some((dev,ino,mark(&self.watches,&file)?));
  }
  let seen=bounded_file(&file,self.uid,RECORD).and_then(|bytes|deadline_of_verified_snapshot(&bytes));
  let receipt=if linked{bounded_file(&file,self.uid,RECEIPT).as_deref().and_then(Receipt::parse).filter(|r|r.schema==2)}else{None};
  if check_dir(&child(&self.runtime,DIR,DIRECTORY)?,self.uid)?!=(dev,ino){return Ok((None,None))}
  Ok((seen,receipt))
 }
 fn timer(&self,absolute:Option<u64>)->io::Result<()>{
  let ms=absolute.unwrap_or(0);
  let t=Itimerspec{interval:Timespec{sec:0,nsec:0},
   value:Timespec{sec:(ms/1000) as _,nsec:((ms%1000)*1_000_000) as _}};
  if unsafe{timerfd_settime(self.timer.as_raw_fd(),1,&t,std::ptr::null_mut())}==0{Ok(())}
  else{Err(io::Error::last_os_error())}
 }
 fn drain_events(&mut self)->bool{
  let mut buf=[0u8;8192];
  for _ in 0..32{
   let len=match self.watches.read(&mut buf){
    Ok(0)=>return false,
    Ok(n)=>n,
    Err(e) if e.kind()==io::ErrorKind::WouldBlock=>return true,
    Err(_)=>return false,
   };
   let mut at=0;
   while at+16<=len{
    let word=|i:usize|u32::from_ne_bytes(buf[at+i..at+i+4].try_into().unwrap());
    let wd=word(0) as i32;let mask=word(4);let n=word(12) as usize;
    if mask&(IN_OVERFLOW|IN_UNMOUNT)!=0||
       wd==self.root_mark&&mask&(IN_SELF|IN_IGNORED)!=0{return false}
    if mask&IN_IGNORED!=0&&self.inbox.is_some_and(|(_,_,w)|w==wd){self.inbox=None}
    at+=16+n;
   }
   if at!=len{return false}
  }
  false
 }
}
#[derive(Clone,Debug,Eq,PartialEq)]
pub struct Receipt{schema:u8,generation:String,challenge:String,epoch:u64,at:u64,until:u64}
impl Receipt{
 fn parse(bytes:&[u8])->Option<Self>{
  let columns:Vec<_>=std::str::from_utf8(bytes).ok()?.strip_suffix('\n')?.split('\t').collect();
  let [schema,generation,challenge,epoch,at,until]=columns.as_slice() else{return None};
  let schema=match *schema{"2"=>2,"3"=>3,"4"=>4,_=>return None};
  let hex=|x:&str|x.len()==32&&x.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b));
  if !hex(generation)||!hex(challenge){return None}
  let number=|x:&str|x.parse::<u64>().ok().filter(|n|n.to_string()==x);
  let (epoch,at,until)=(number(epoch)?,number(at)?,number(until)?);
  if at>=until||until-at>30_000||!crate::proposal_review::now().is_some_and(|n|at<=n&&n<until){return None}
  Some(Self{schema,generation:(*generation).into(),challenge:(*challenge).into(),epoch,at,until})
 }
}
pub struct Issuer{schema:u8,dir:File,generation:String,challenge:String,epoch:u64,at:u64,until:u64}
impl Issuer{
 pub fn publish(generation:String,challenge:String,epoch:u64,at:u64,until:u64)->Option<Self>{
  Self::publish_for(2,generation,challenge,epoch,at,until)
 }
 pub fn publish_notice(generation:String,challenge:String,epoch:u64,at:u64,until:u64)->Option<Self>{
  Self::publish_for(3,generation,challenge,epoch,at,until)
 }
 pub fn publish_shortcut(generation:String,challenge:String,epoch:u64,at:u64,until:u64)->Option<Self>{
  Self::publish_for(4,generation,challenge,epoch,at,until)
 }
 fn publish_for(schema:u8,generation:String,challenge:String,epoch:u64,at:u64,until:u64)->Option<Self>{
  let uid=unsafe{getuid()};
  let root=runtime(uid).ok()?;
  // User runtime only; no paths supplied by either D-Bus client or phone.
  unsafe{mkdirat(root.as_raw_fd(),c(DIR).as_ptr(),0o700);}
  let dir=child(&root,DIR,DIRECTORY).ok()?;
  let id=check_dir(&dir,uid).ok()?;
  let tmp=format!("review-v2-{generation}.next");
  let mut f=from_fd(unsafe{openat(dir.as_raw_fd(),c(&tmp).as_ptr(),CLOEXEC|NOFOLLOW|0xC1,0o600u32)}).ok()?; // WRONLY|CREAT|EXCL
  let ok=writeln!(f,"{schema}\t{generation}\t{challenge}\t{epoch}\t{at}\t{until}").is_ok()&&f.sync_all().is_ok()
   &&child(&root,DIR,DIRECTORY).and_then(|d|check_dir(&d,uid)).ok()==Some(id)
   &&unsafe{renameat(dir.as_raw_fd(),c(&tmp).as_ptr(),dir.as_raw_fd(),c(match schema{2=>GRANT,3=>NOTICE_GRANT,_=>RETURN_GRANT}).as_ptr())}==0;
  if !ok{
   unsafe{unlinkat(dir.as_raw_fd(),c(&tmp).as_ptr(),0);}
   return None
  }
  Some(Self{schema,dir,generation,challenge,epoch,at,until})
 }
 pub fn matches(&self,r:&Receipt)->bool{
  self.schema==r.schema&&self.generation==r.generation&&self.challenge==r.challenge&&self.epoch==r.epoch&&self.at<=r.at&&self.until==r.until
   &&crate::proposal_review::now().is_some_and(|n|r.at<=n&&n<r.until)
 }
}
impl Drop for Issuer{
 fn drop(&mut self){unsafe{unlinkat(self.dir.as_raw_fd(),c(match self.schema{2=>GRANT,3=>NOTICE_GRANT,_=>RETURN_GRANT}).as_ptr(),0);}}
}
impl PhoneWatch{

 pub fn rearm_notice(&mut self,deadline:Option<u64>){
  if let Some(w)=self.watch.as_mut().filter(|w|!w.disabled){
   let mut next=deadline;
   for d in self.pending.map(FreshAdvisory::deadline_ms).into_iter().chain(self.receipt.iter().map(|r|r.until)){
    next=Some(next.map_or(d,|n|n.min(d)));
   }
   if w.timer(next).is_err(){w.disabled=true;}
  }
 }
 pub fn can_watch_notice(&self)->bool{self.watch.as_ref().is_some_and(|w|!w.disabled)}
 pub fn shortcut(&self)->Option<Receipt>{self.read_receipt(RETURN_RECEIPT,4)}
 pub fn notice(&self)->Option<Receipt>{self.read_receipt(NOTICE_RECEIPT,3)}
 fn read_receipt(&self,name:&str,schema:u8)->Option<Receipt>{
  let w=self.watch.as_ref().filter(|w|!w.disabled)?;
  check_dir(&w.runtime,w.uid).ok()?;
  let dir=child(&w.runtime,DIR,DIRECTORY).ok()?;
  let id=check_dir(&dir,w.uid).ok()?;
  let bytes=bounded_file(&dir,w.uid,name)?;
  if check_dir(&child(&w.runtime,DIR,DIRECTORY).ok()?,w.uid).ok()?!=id{return None}
  Receipt::parse(&bytes).filter(|r|r.schema==schema)
 }
 pub fn review_reported(&self,review:&crate::proposal_review::Review)->bool{
  self.receipt.as_ref().is_some_and(|r|review.accepts_receipt(r))
 }
 pub fn status(&self)->Advisory{self.pending.map_or(Advisory::Absent,FreshAdvisory::status)}
 pub unsafe fn arm(&mut self,data:P){
  let Ok(w)=Watch::new() else{return};
  let files=w.watches.as_raw_fd();
  let timer=w.timer.as_raw_fd();
  self.watch=Some(w);
  const CONDITIONS:i32=1|8|16|32; // G_IO_IN/ERR/HUP/NVAL
  g_unix_fd_add(files,CONDITIONS,updated,data);
  g_unix_fd_add(timer,CONDITIONS,expired,data);
 }
}
pub unsafe fn refresh(data:P){
 let s=&mut *data.cast::<State>();
 let linked=s.review.linked;
 let expired=s.connect.expire_notice()|s.connect.expire_shortcut();
 let notice_deadline=s.connect.notice_deadline().into_iter().chain(s.connect.shortcut_deadline()).min();
 let (next,receipt)=s.phone.watch.as_mut().filter(|w|!w.disabled).map(|w|{
  let (record,receipt)=w.read(linked).unwrap_or_default();
  let deadline=record.map(FreshAdvisory::deadline_ms).into_iter().chain(receipt.iter().map(|r|r.until)).chain(notice_deadline).min();
  if w.timer(deadline).is_err(){w.disabled=true;return (None,None)}
  (record,receipt)
 }).unwrap_or_default();
 let receipt=s.review.observe_receipt(receipt);
 if s.connect.notice_enabled{crate::manual_connect::notice(s,data);}
 if s.connect.return_enabled{crate::manual_connect::shortcut(s,data);}
 if expired||s.phone.pending!=next||s.phone.receipt!=receipt{s.phone.pending=next;s.phone.receipt=receipt;emit_handoff(s);}
}
unsafe extern "C" fn updated(_fd:i32,condition:i32,data:P)->i32{
 let s=&mut *data.cast::<State>();
 let Some(w)=s.phone.watch.as_mut().filter(|w|!w.disabled) else{return 0};
 if condition&!1!=0||!w.drain_events(){w.disabled=true;let _=w.timer(None);refresh(data);return 0}
 refresh(data);1
}
unsafe extern "C" fn expired(_fd:i32,condition:i32,data:P)->i32{
 let s=&mut *data.cast::<State>();
 let Some(w)=s.phone.watch.as_mut().filter(|w|!w.disabled) else{return 0};
 let mut ticks=[0u8;8];
 if condition&!1==0{
  match w.timer.read(&mut ticks){
   Ok(8)=>{refresh(data);return 1}
   Err(e) if e.kind()==io::ErrorKind::WouldBlock=>return 1, // queued readiness after re-arm
   _=>{}
  }
 }
 w.disabled=true;refresh(data);0
}
