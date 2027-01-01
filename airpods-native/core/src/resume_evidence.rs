//! Private, read-only MPRIS evidence. It is neither a route certificate nor authority.
//! Intentionally not exposed via Handoff1/JSON and not used by the existing Pause path.
#![allow(dead_code)]
use crate::{provider_guard::unique,provider_readback::{owner,small_call,u32v},tuple,vtext,V,DBUS,P};
const BUS_PATH:&str="/org/freedesktop/DBus";
const OBJECT:&str="/org/mpris/MediaPlayer2";
const PLAYER:&str="org.mpris.MediaPlayer2.Player";
const PREFIX:&str="org.mpris.MediaPlayer2.";
const PROPS:&str="org.freedesktop.DBus.Properties";

#[derive(Clone,Copy,Eq,PartialEq)]
enum State { Playing, Paused }
#[derive(Clone,Eq,PartialEq)]
struct Snapshot { state:State, track:String }
#[derive(Eq,PartialEq)]
struct Peer<'a> { name:&'a str, unique:&'a str, pid:u32 }

fn project(response:&V, expected:State)->Option<Snapshot>{
 if !response.ty("(a{sv})"){return None}
 let map=response.child(0)?;
 if !(3..=64).contains(&map.count()) || !map.truth("CanControl") || !map.truth("CanPlay"){return None}
 let state=match map.field("PlaybackStatus","s")?.as_str(){
  "Playing"=>State::Playing,"Paused"=>State::Paused,_=>return None
 };
 if state!=expected{return None}
 let metadata=map.get("Metadata")?;
 if !metadata.ty("a{sv}") || !(1..=128).contains(&metadata.count()){return None}
 let mut track=None;
 for i in 0..metadata.count() {
  let row=metadata.child(i)?;
  if row.child(0)?.text("s")?.as_str()=="mpris:trackid" {
   if track.is_some(){return None}
   let boxed=row.child(1)?;
   if !boxed.ty("v"){return None}
   track=V::new(unsafe{crate::g_variant_get_variant(boxed.0)})?.text("o");
   if track.is_none(){return None}
  }
 }
 let track=track.filter(|s|s.len()<=512&&s!="/"&&s!="/org/mpris/MediaPlayer2/TrackList/NoTrack")?;
 Some(Snapshot{state,track})
}
fn snapshot(bus:P, peer:&Peer<'_>, expected:State)->Option<Snapshot>{
 let suffix=peer.name.strip_prefix(PREFIX)?;
 if suffix.is_empty()||suffix.len()>180||!suffix.bytes().all(|c|c.is_ascii_alphanumeric()||b"_.-".contains(&c))||
  !unique(peer.unique)||peer.pid==0||peer.pid>=1<<31{return None}
 let pinned=|| {
  if owner(bus,peer.name).as_deref()!=Some(peer.unique){return false}
  let pid=small_call(bus,DBUS,BUS_PATH,DBUS,"GetConnectionUnixProcessID",tuple(&[vtext(peer.unique)]))
    .filter(|v|v.ty("(u)")).and_then(|v|v.child(0)).and_then(u32v);
  #[cfg(debug_assertions)]
  let pid=pid.or_else(||option_env!("AIRPODS_BUILD_TEST_PROVIDER_GRAPH_PLAYER_PID")
   .filter(|_|peer.name=="org.mpris.MediaPlayer2.Test"&&
     std::env::var("DBUS_SESSION_BUS_ADDRESS").is_ok_and(|a|a.starts_with("nonce-tcp:host=127.0.0.1,")))
   .and_then(|v|v.parse::<u32>().ok()));
  pid==Some(peer.pid)
 };
 if !pinned(){return None}
 let response=small_call(bus,peer.unique,OBJECT,PROPS,"GetAll",tuple(&[vtext(PLAYER)]))?;
 let sample=project(&response,expected)?;
 pinned().then_some(sample)
}
#[derive(Clone)]
pub(crate) struct SessionTrack(Snapshot);
impl SessionTrack{
 pub(crate) fn capture(bus:P,t:&crate::provider_graph::Target)->Option<Self>{
  let name=t.name();
  snapshot(bus,&Peer{name:&name,unique:t.unique(),pid:t.pid()},State::Playing).map(Self)
 }
 pub(crate) fn matches(&self,bus:P,t:&crate::provider_graph::Target,playing:bool)->bool{
  let name=t.name();
  snapshot(bus,&Peer{name:&name,unique:t.unique(),pid:t.pid()},if playing{State::Playing}else{State::Paused})
    .is_some_and(|sample|sample.track==self.0.track)
 }
}
fn same_track(before:&Snapshot, paused:&Snapshot)->bool{
 before.state==State::Playing && paused.state==State::Paused && before.track==paused.track
}

#[cfg(test)]
mod tests {
 use super::*;
 use crate::{S,NONE,c};
 #[link(name="libglib-2.0.so.0",kind="dylib",modifiers="+verbatim")]
 extern "C"{fn g_variant_parse(ty:P,text:S,end:S,endptr:*mut S,err:*mut P)->P;}
 fn parse(s:&str)->V{
  V::new(unsafe{g_variant_parse(NONE,c(s).as_ptr(),std::ptr::null(),std::ptr::null_mut(),std::ptr::null_mut())}).unwrap()
 }
 fn make(state:&str,track:&str)->V{
  parse(&format!("({{'PlaybackStatus': <'{state}'>, 'CanControl': <true>, 'CanPlay': <true>, 'Metadata': <{{{track}}}>}},)"))
 }
 #[test]
 fn typed_same_track_only() {
  let o="'mpris:trackid': <objectpath '/private/track1'>";
  let playing=project(&make("Playing",o),State::Playing).unwrap();
  let paused=project(&make("Paused",o),State::Paused).unwrap();
  assert!(same_track(&playing,&paused));
  let changed=project(&make("Paused","'mpris:trackid': <objectpath '/private/track2'>"),State::Paused).unwrap();
  assert!(!same_track(&playing,&changed));
  assert!(project(&make("Playing",o),State::Paused).is_none());
  assert!(project(&make("Stopped",o),State::Paused).is_none());
 }
 #[test]
 fn malformed_or_missing_track_is_unknown() {
  for v in ["'mpris:trackid': <'/private/track1'>","'mpris:trackid': <objectpath '/'>",
   "'mpris:trackid': <objectpath '/org/mpris/MediaPlayer2/TrackList/NoTrack'>",
   "'mpris:trackid': <objectpath '/one'>, 'mpris:trackid': <objectpath '/two'>",
   "'xesam:title': <'irrelevant'>"]{assert!(project(&make("Paused",v),State::Paused).is_none());}
 }
 #[test]
 fn private_bus_fixture() {
  let Ok(expected)=std::env::var("AIRPODS_TEST_PRIVATE_RESUME_PID") else{return};
  let pid=expected.parse().unwrap();
  let bus=unsafe{crate::g_bus_get_sync(2,NONE,std::ptr::null_mut())};
  let name="org.mpris.MediaPlayer2.AirPodsNativeResumeFixture";
  let u=owner(bus,name).unwrap();
  let peer=Peer{name,unique:&u,pid};
  if std::env::var("DBUS_SESSION_BUS_ADDRESS").is_ok_and(|s|s.starts_with("nonce-tcp:host=127.0.0.1,")){
   assert!(snapshot(bus,&peer,State::Paused).is_none());
   return;
  }
  let a=snapshot(bus,&peer,State::Paused).expect("exact paused evidence in fake player");
  assert!(a.track=="/private/fixture");
  assert!(snapshot(bus,&peer,State::Playing).is_none());
  assert!(snapshot(bus,&Peer{pid:pid+1,..peer},State::Paused).is_none());
 }
}

/// Pairing of our own accepted Pause and one actual Paused signal. Signal and
/// reply can arrive in either order. This is only candidate evidence, not Play.
#[derive(Clone,Copy,Eq,PartialEq)]
pub(super) enum PauseEdge { Waiting, Candidate, Revoked }
pub(super) struct AcceptedPause {
    pub(super) until:u64,
    track:Snapshot,
    phase:PauseEdge,
    saw_paused:bool,
    saw_ack:bool,
}
impl AcceptedPause {
    pub(super) fn capture(bus:P,target:&crate::provider_graph::Target,until:u64)->Option<Self>{
        let name=target.name();
        let track=snapshot(bus,&Peer{name:&name,unique:target.unique(),pid:target.pid()},State::Playing)?;
        Some(Self::new(track,until))
    }
    fn new(track:Snapshot,until:u64)->Self{
        Self{until,track,phase:PauseEdge::Waiting,saw_ack:false,saw_paused:false}
    }
    pub(super) fn observe(&mut self,now:u64,edge:Option<&str>)->PauseEdge{
        if now>=self.until || edge!=Some("Paused") || self.saw_paused{return self.revoke()}
        self.saw_paused=true;
        self.advance()
    }
    pub(super) fn acknowledge(&mut self,now:u64,accepted:bool)->PauseEdge{
        if now>=self.until || !accepted || self.saw_ack{return self.revoke()}
        self.saw_ack=true;
        self.advance()
    }
    fn advance(&mut self)->PauseEdge{
        if self.phase==PauseEdge::Waiting && self.saw_ack && self.saw_paused{
            self.phase=PauseEdge::Candidate;
        }
        self.phase
    }
    pub(super) fn recheck(&self,now:u64,bus:P,target:&crate::provider_graph::Target)->bool{
        if now>=self.until || self.phase!=PauseEdge::Candidate{return false}
        let name=target.name();
        snapshot(bus,&Peer{name:&name,unique:target.unique(),pid:target.pid()},State::Paused)
            .is_some_and(|x|same_track(&self.track,&x))
    }
    fn revoke(&mut self)->PauseEdge{self.phase=PauseEdge::Revoked;self.phase}
}

/// Interpret only the expected single PlaybackStatus delta from the pinned
/// player. If this event touches other protected fields, treat it as manual or
/// invalidated even when it also reports Paused.
pub(super) fn one_paused_edge(args:&V)->bool{one_session_edge(args,false)}
pub(crate) fn one_session_edge(args:&V,playing:bool)->bool{
    if !args.ty("(sa{sv}as)")||args.child(0).and_then(|v|v.text("s")).as_deref()!=Some(PLAYER){return false}
    let (Some(changed),Some(invalid))=(args.child(1),args.child(2))else{return false};
    let critical=["PlaybackStatus","CanPause","CanPlay","CanControl","Metadata"];
    invalid.count()<=64 && changed.count()<=64 &&
      !(0..invalid.count()).any(|i|invalid.child(i).and_then(|v|v.text("s")).as_deref().is_some_and(|k|critical.contains(&k))) &&
      changed.field("PlaybackStatus","s").as_deref()==Some(if playing{"Playing"}else{"Paused"}) &&
      !critical[1..].iter().any(|k|changed.get(k).is_some())
}

#[cfg(test)]
mod edge_tests {
 use super::*;
 fn lease()->AcceptedPause{
   AcceptedPause::new(Snapshot{state:State::Playing,track:"/fixture/track".into()},100)
 }
 #[test]
 fn reply_and_signal_can_arrive_in_either_order(){
   let mut x=lease();
   assert!(x.observe(10,Some("Paused"))==PauseEdge::Waiting);
   assert!(x.acknowledge(12,true)==PauseEdge::Candidate);
   let mut y=lease();
   assert!(y.acknowledge(10,true)==PauseEdge::Waiting);
   assert!(y.observe(12,Some("Paused"))==PauseEdge::Candidate);
 }
 #[test]
 fn abort_or_intervention_is_terminal(){
   let mut x=lease();
   assert!(x.observe(1,Some("Playing"))==PauseEdge::Revoked);
   assert!(x.acknowledge(2,true)==PauseEdge::Revoked);
   let mut y=lease();
   assert!(y.observe(10,Some("Paused"))==PauseEdge::Waiting);
   assert!(y.acknowledge(10,false)==PauseEdge::Revoked);
   let mut q=lease();
   assert!(q.acknowledge(20,true)==PauseEdge::Waiting);
   assert!(q.observe(100,Some("Paused"))==PauseEdge::Revoked);
   let mut z=lease();
   z.observe(1,Some("Paused"));
   z.acknowledge(2,true);
   assert!(z.observe(3,Some("Paused"))==PauseEdge::Revoked);
 }
}
