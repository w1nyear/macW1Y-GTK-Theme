// SPDX-License-Identifier: AGPL-3.0-only
//! One already-connected local pair, one kernel adapter, one attempt.
//! This module does not pair, discover, select a default, or open wire features.
use super::PRIVATE_TRIAL;
use anyhow::{Context,Result,ensure};
use bluer::Address;
use futures_util::StreamExt;
use std::{future::Future,io::{self,Read},time::Instant};
use tokio::time::{Duration,timeout};
use zbus::{Connection,Proxy,fdo,proxy::{Builder as ProxyBuilder,CacheProperties},OwnedObjectPath,OwnedVariant,zvariant::Variant};

const BLUEZ:&str="org.bluez";
const DEVICE:&str="org.bluez.Device1";
const ADAPTER:&str="org.bluez.Adapter1";
const OB:&str="org.airpodsnative.Observer1";
const PROPS:&str="org.freedesktop.DBus.Properties";
const OBJECT:&str="org.freedesktop.DBus.ObjectManager";
const AUDIO_SERVICE:&str="74ec2172-0bad-4d01-8f77-997b2be0722a";
const IO_DEADLINE:Duration=Duration::from_millis(700);

#[derive(Clone)]
pub(super) struct Scope{pub(super) bluez:String,pub(super) adapter:String,device:String,pub(super) remote:Address,caller:String}
#[derive(Clone,Copy,Debug,Eq,PartialEq)]
pub(super) struct Validated{pub(super) local:Address,pub(super) remote:Address}
#[repr(C)]
struct Poll{fd:i32,events:i16,revents:i16}
unsafe extern "C"{fn poll(fds:*mut Poll,nfds:usize,timeout:i32)->i32;}

fn input()->Option<Vec<u8>>{
 let fd=std::fs::read_link("/proc/self/fd/0").ok()?;
 if !fd.to_str().is_some_and(|s|s.starts_with("pipe:[")&&s.ends_with(']')){return None}
 let mut input=io::stdin().lock();
 let mut data=Vec::new();
 let cutoff=Instant::now()+std::time::Duration::from_secs(2);
 loop{
  let left=cutoff.checked_duration_since(Instant::now())?;
  let mut f=Poll{fd:0,events:1,revents:0};
  if unsafe{poll(&mut f,1,left.as_millis().clamp(1,2000) as i32)}!=1||f.revents&(1|16)==0{return None}
  let mut bytes=[0;129];
  let n=input.read(&mut bytes).ok()?;
  if n==0{return Some(data)}
  if data.len()+n>128{return None}
  data.extend_from_slice(&bytes[..n]);
 }
}
fn parse(bytes:&[u8],caller:&str)->Option<Scope>{
 let unique=crate::ipc::lab_binding::unique;
 if bytes.len()>128||!unique(caller){return None}
 let line=std::str::from_utf8(bytes).ok()?.strip_suffix('\n')?;
 let mut f=line.split('\t');
 let bluez=f.next()?;
 let adapter=f.next()?;
 let device=f.next()?;
 if f.next().is_some()||!unique(bluez){return None}
 let h=adapter.strip_prefix("/org/bluez/hci")?;
 if h.is_empty()||h.len()>6||!h.bytes().all(|b|b.is_ascii_digit()){return None}
 let suffix=device.strip_prefix(adapter)?.strip_prefix("/dev_")?;
 if suffix.len()!=17||suffix.split('_').count()!=6||
  !suffix.split('_').all(|p|p.len()==2&&p.bytes().all(|b|b.is_ascii_digit()||(b'A'..=b'F').contains(&b))){return None}
 let remote=suffix.replace('_',":").parse::<Address>().ok()?;
 if remote==Address::any(){return None}
 Some(Scope{bluez:bluez.into(),adapter:adapter.into(),device:device.into(),remote,caller:caller.into()})
}
impl Scope{
 pub(super) async fn from_operator()->Result<Self>{
  ensure!(PRIVATE_TRIAL&&std::env::var("PLASMAPODS_LAB_SUPERVISED_SCOPE").as_deref()==Ok("1"),
   "Supervised scope is unavailable without its explicit private trial");
  let caller=std::env::var("PLASMAPODS_LAB_BINDING_CALLER").ok().context("Missing supervised caller")?;
  let bytes=tokio::task::spawn_blocking(input).await?.context("Invalid supervised scope pipe")?;
  parse(&bytes,&caller).context("Invalid supervised scope")
 }
}
async fn named(bus:&Connection,name:&str)->Option<String>{
 let p=fdo::DBusProxy::new(bus).await.ok()?;
 p.get_name_owner(name.try_into().ok()?).await.ok().map(|n|n.as_str().to_owned())
}
pub(super) async fn validate(system:&Connection,session:&Connection,scope:&Scope)->Option<Validated>{
 timeout(IO_DEADLINE,async{
  if named(system,BLUEZ).await.as_deref()!=Some(scope.bluez.as_str())||
     named(session,OB).await.as_deref()!=Some(scope.caller.as_str()){return None}
  let d=ProxyBuilder::<Proxy<'_>>::new(system).destination(scope.bluez.as_str()).path(scope.device.as_str())
   .interface(DEVICE).cache_properties(CacheProperties::No).build().await.ok()?;
  let a=ProxyBuilder::<Proxy<'_>>::new(system).destination(scope.bluez.as_str()).path(scope.adapter.as_str())
   .interface(ADAPTER).cache_properties(CacheProperties::No).build().await.ok()?;
  let selected=d.get_property::<OwnedObjectPath>("Adapter").await.ok()?;
  if selected.as_str()!=scope.adapter||
     !d.get_property::<bool>("Connected").await.ok()?||
     !d.get_property::<bool>("Paired").await.ok()?||
     !d.get_property::<bool>("ServicesResolved").await.ok()?||
     d.get_property::<bool>("Blocked").await.ok()?||
     !a.get_property::<bool>("Powered").await.ok()?{return None}
  let remote=d.get_property::<String>("Address").await.ok()?.parse::<Address>().ok()?;
  let local=a.get_property::<String>("Address").await.ok()?.parse::<Address>().ok()?;
  let uuids=d.get_property::<Vec<String>>("UUIDs").await.ok()?;
  if remote!=scope.remote||local==Address::any()||local==remote||
     !uuids.iter().any(|id|id.eq_ignore_ascii_case(AUDIO_SERVICE)){return None}
  if named(system,BLUEZ).await.as_deref()!=Some(scope.bluez.as_str())||
     named(session,OB).await.as_deref()!=Some(scope.caller.as_str()){return None}
  Some(Validated{local,remote})
 }).await.ok().flatten()
}
pub(super) async fn scope_watch<'a>(system:&'a Connection,session:&'a Connection,s:&'a Scope)->Result<impl Future<Output=()>+'a>{
 let db=fdo::DBusProxy::new(system).await?;
 let native=fdo::DBusProxy::new(session).await?;
 let mut owner=db.receive_name_owner_changed_with_args(&[(0,BLUEZ)]).await?;
 let mut caller=native.receive_name_owner_changed_with_args(&[(0,OB)]).await?;
 let d=Proxy::new(system,s.bluez.as_str(),s.device.as_str(),PROPS).await?;
 let a=Proxy::new(system,s.bluez.as_str(),s.adapter.as_str(),PROPS).await?;
 let cat=Proxy::new(system,s.bluez.as_str(),"/",OBJECT).await?;
 let mut de=d.receive_signal_with_args("PropertiesChanged",&[(0,DEVICE)]).await?;
 let mut ae=a.receive_signal_with_args("PropertiesChanged",&[(0,ADAPTER)]).await?;
 let mut rm=cat.receive_signal("InterfacesRemoved").await?;
 let mut add=cat.receive_signal("InterfacesAdded").await?;
 Ok(async move{
  loop{
   let property=|message:Option<zbus::Message>,keys:&[&str]|message.is_none_or(|m|
    m.body().deserialize::<(&str,std::collections::HashMap<&str,Variant<'_>>,Vec<&str>)>()
    .map_or(true, |(_,changes,invalid)|keys.iter().any(|k|changes.contains_key(k)||invalid.contains(k))));
   let exact=|p:OwnedObjectPath|p.as_str()==s.device||p.as_str()==s.adapter;
   tokio::select!{biased;
    _=owner.next()=>return,
    _=caller.next()=>return,
    m=de.next()=>if property(m,&["Paired","Connected","ServicesResolved","Blocked","Adapter","Address","UUIDs"]){return},
    m=ae.next()=>if property(m,&["Powered","Address"]){return},
    m=rm.next()=>if m.is_none_or(|msg|msg.body().deserialize::<(OwnedObjectPath,Vec<String>)>().map_or(true,|(p,_)|exact(p))){return},
    m=add.next()=>if m.is_none_or(|msg|msg.body().deserialize::<(OwnedObjectPath,std::collections::HashMap<String,std::collections::HashMap<String,OwnedVariant>>)>().map_or(true,|(p,_)|exact(p))){return},
   }
  }
 })
}

pub(super) async fn one_link<C,L,T,O,OF,V,VF,Owned>(
 loss:L,check:C,open:O,connected:V,
)->Result<()>
where
 C:Fn()->T,T:Future<Output=Option<Validated>>,L:Future<Output=()>,
 O:FnOnce(Validated)->OF,OF:Future<Output=Result<Owned>>,
 V:FnOnce(Owned)->VF,VF:Future<Output=Result<()>>,
{
 tokio::pin!(loss);
 let first=tokio::select!{biased;
  _=&mut loss=>return Ok(()),
  value=check()=>value.context("Exact supervised pair unavailable")?,
 };
 let link=tokio::select!{biased;
  _=&mut loss=>return Ok(()),
  result=timeout(Duration::from_secs(22),open(first))=>result??,
 };
 let current=tokio::select!{biased;
  _=&mut loss=>return Ok(()),
  value=check()=>value.context("Supervised pair changed after opening")?,
 };
 ensure!(first==current,"Supervised adapter changed after opening");
 tokio::select!{biased;
  _=&mut loss=>Ok(()),
  result=connected(link)=>result,
 }
}


#[cfg(test)]
mod wire_tests{
 use super::*;
 use std::sync::{Arc,atomic::{AtomicBool,AtomicUsize,Ordering}};
 use tokio::sync::oneshot;
 use zbus::{connection::{Builder,AuthMechanism},Variant};
 const AD:&str="/org/bluez/hci17";
 const DEV:&str="/org/bluez/hci17/dev_02_00_00_00_00_42";
 const OTHER_AD:&str="/org/bluez/hci18";
 const OTHER_DEV:&str="/org/bluez/hci18/dev_02_00_00_00_00_42";
 #[derive(Clone)]
 struct States{connected:Arc<AtomicBool>,calls:Arc<AtomicUsize>}
 struct D{states:States,adapter:&'static str}
 #[zbus::interface(name="org.bluez.Device1")]
 impl D{
  #[zbus(property)] fn adapter(&self)->OwnedObjectPath{
   self.states.calls.fetch_add(1,Ordering::SeqCst);
   self.adapter.try_into().unwrap()
  }
  #[zbus(property)] fn connected(&self)->bool{self.states.connected.load(Ordering::SeqCst)}
  #[zbus(property)] fn paired(&self)->bool{true}
  #[zbus(property)] fn services_resolved(&self)->bool{true}
  #[zbus(property)] fn blocked(&self)->bool{false}
  #[zbus(property)] fn address(&self)->&str{"02:00:00:00:00:42"}
  #[zbus(property,name="UUIDs")] fn uuids(&self)->Vec<&str>{vec![AUDIO_SERVICE]}
 }
 struct A{address:&'static str,states:States}
 #[zbus::interface(name="org.bluez.Adapter1")]
 impl A{
  #[zbus(property)] fn address(&self)->&str{self.address}
  #[zbus(property)] fn powered(&self)->bool{self.states.calls.fetch_add(1,Ordering::SeqCst);true}
 }
 async fn peer(addr:&str)->Connection{
  Builder::address(addr).auth_mechanism(AuthMechanism::Anonymous).build().await.unwrap()
 }
 struct Owned(Arc<AtomicUsize>);
 impl Drop for Owned{fn drop(&mut self){self.0.fetch_add(1,Ordering::SeqCst);}}

 #[tokio::test(flavor="current_thread")]
 async fn actual_scope_pin_only_opens_selected_and_drops_one_on_loss(){
  let addr=std::env::var("PLASMAPODS_SCOPE_FIXTURE_BUS").expect("explicit private fixture bus");
  assert!(addr.starts_with("nonce-tcp:host=127.0.0.1,"));
  let control=peer(&addr).await;
  let blue=peer(&addr).await;
  let caller=peer(&addr).await;
  let alternate=peer(&addr).await;
  let primary=States{connected:Arc::new(AtomicBool::new(true)),calls:Arc::new(AtomicUsize::new(0))};
  let secondary=States{connected:Arc::new(AtomicBool::new(true)),calls:Arc::new(AtomicUsize::new(0))};
  blue.object_server().at(DEV,D{states:primary.clone(),adapter:AD}).await.unwrap();
  blue.object_server().at(AD,A{address:"02:00:00:00:00:17",states:primary.clone()}).await.unwrap();
  blue.object_server().at(OTHER_DEV,D{states:secondary.clone(),adapter:OTHER_AD}).await.unwrap();
  blue.object_server().at(OTHER_AD,A{address:"02:00:00:00:00:18",states:secondary.clone()}).await.unwrap();
  // No ObjectManager/catalog/default-adapter API is provided in this fixture.
  blue.request_name(BLUEZ).await.unwrap();
  caller.request_name(OB).await.unwrap();
  let blue_name=blue.unique_name().unwrap().as_str();
  let native=caller.unique_name().unwrap().as_str();
  let frame=format!("{blue_name}\t{AD}\t{DEV}\n");
  let scope=parse(frame.as_bytes(),native).unwrap();
  let opens=Arc::new(AtomicUsize::new(0));
  let drops=Arc::new(AtomicUsize::new(0));
  // Detached/invalid startup never calls the kernel-open seam.
  primary.connected.store(false,Ordering::SeqCst);
  assert!(one_link(scope_watch(&control,&control,&scope).await.unwrap(),
   ||validate(&control,&control,&scope),|_|async{opens.fetch_add(1,Ordering::SeqCst);Ok(Owned(drops.clone()))},
   |_|async{Ok(())}).await.is_err());
  assert_eq!(opens.load(Ordering::SeqCst),0);
  primary.connected.store(true,Ordering::SeqCst);
  // Provider scope lost/changed after fake open and before first usable link.
  assert!(one_link(scope_watch(&control,&control,&scope).await.unwrap(),
   ||validate(&control,&control,&scope),|v|{
    assert_eq!(v.local,"02:00:00:00:00:17".parse::<Address>().unwrap());
    opens.fetch_add(1,Ordering::SeqCst);
    primary.connected.store(false,Ordering::SeqCst);
    async{Ok(Owned(drops.clone()))}
   },|_|async{panic!("stale pairing never entered live scope")}).await.is_err());
  assert_eq!(opens.load(Ordering::SeqCst),1);
  assert_eq!(drops.load(Ordering::SeqCst),1);
  primary.connected.store(true,Ordering::SeqCst);
  let (entered_tx,entered_rx)=oneshot::channel();
  let lost=scope_watch(&control,&control,&scope).await.unwrap();
  let action=one_link(lost,||validate(&control,&control,&scope),|v|{
   assert_eq!(v.local,"02:00:00:00:00:17".parse::<Address>().unwrap());
   assert_eq!(v.remote,"02:00:00:00:00:42".parse::<Address>().unwrap());
   opens.fetch_add(1,Ordering::SeqCst);async{Ok(Owned(drops.clone()))}
  },|link|async move{
   let _link=link;
   entered_tx.send(()).unwrap();
   std::future::pending::<Result<()>>().await
  });
  let signal=async{
   entered_rx.await.unwrap();
   let changes=std::collections::HashMap::from([("Powered",Variant::Bool(false))]);
   blue.emit_signal(None::<&str>,AD,PROPS,"PropertiesChanged",&(ADAPTER,changes,Vec::<&str>::new())).await.unwrap();
  };
  timeout(Duration::from_secs(3),async{tokio::join!(action,signal).0}).await.unwrap().unwrap();
  assert_eq!(opens.load(Ordering::SeqCst),2);
  assert_eq!(drops.load(Ordering::SeqCst),2);
  assert_eq!(secondary.calls.load(Ordering::SeqCst),0);
  let (enter,ready)=oneshot::channel();
  let loss=scope_watch(&control,&control,&scope).await.unwrap();
  let owned=one_link(loss,||validate(&control,&control,&scope),|candidate|{
   assert_eq!(candidate.local,"02:00:00:00:00:17".parse::<Address>().unwrap());
   opens.fetch_add(1,Ordering::SeqCst);async{Ok(Owned(drops.clone()))}
  },|link|async move{
   let _link=link;
   enter.send(()).unwrap();
   std::future::pending::<Result<()>>().await
  });
  let replace=async{
   ready.await.unwrap();
   blue.release_name(BLUEZ).await.unwrap();
   alternate.request_name(BLUEZ).await.unwrap();
  };
  timeout(Duration::from_secs(3),async{tokio::join!(owned,replace).0}).await.unwrap().unwrap();
  assert!(validate(&control,&control,&scope).await.is_none());
  assert_eq!(opens.load(Ordering::SeqCst),3);
  assert_eq!(drops.load(Ordering::SeqCst),3);
  assert_eq!(secondary.calls.load(Ordering::SeqCst),0);
 }

 #[test]
 fn rejects_malformed_scope_and_wrong_adapter_before_bus(){
  for line in [":1.9\t/org/bluez/hci17\t/org/bluez/hci18/dev_02_00_00_00_00_42\n",
               "org.bluez\t/org/bluez/hci17\t/org/bluez/hci17/dev_02_00_00_00_00_42\n",
               ":1.9\t/org/bluez/hci17\t/org/bluez/hci17/dev_00_00_00_00_00_00\n"]{
   assert!(parse(line.as_bytes(),":1.2").is_none());
  }
 }
}
