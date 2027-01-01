use crate::{Arbiter,Event,Loss,Side};
#[derive(Debug,Clone,Copy,PartialEq,Eq)]
pub struct ObservedPolicy{scope:bool,route:Option<Side>}
impl ObservedPolicy{
 pub const UNKNOWN:Self=Self{scope:false,route:None};
 pub fn route(self)->&'static str{
  if self.route==Some(Side::Fedora){"fedora-airpods"}else{"unknown"}
 }
 pub fn reason(self)->&'static str{
  if !self.scope{"observer-epoch-unavailable"}
  else if self.route==Some(Side::Fedora){"explicit-intent-required"}
  else{"local-route-unobserved"}
 }
}
#[derive(Default)]
pub struct ReadOnlyPolicy{
 reducer:Arbiter,
 highwater:u64,
 scope:Option<(String,u64)>,
 route:Option<Side>,
}
impl ReadOnlyPolicy{
 fn reset(&mut self){
  if let Some((_,old))=self.scope.take(){
   // Revocation is the only reducer event available in the observation
   // bridge. There is no manufactured lease or route acknowledgement.
   let _=self.reducer.handle(Event::Revoke(old,Loss::Owner));
  }
  self.route=None;
 }
 pub fn scope(&mut self,source:Option<(&str,u64)>){
  let Some((owner,epoch))=source else{self.reset();return};
  if self.scope.as_ref().is_some_and(|(o,e)|o==owner&&*e==epoch){return}
  self.reset();
  if epoch<=self.highwater||!owner.starts_with(':'){return}
  self.highwater=epoch;
  self.scope=Some((owner.into(),epoch));
 }
 /// Only a source-qualified exact AirPods playback link. Absence gives no
 /// positive remote claim; capture and communication never reach this API.
 pub fn playback(&mut self,epoch:u64,verified_fedora:bool){
  if self.scope.as_ref().is_some_and(|(_,e)|*e==epoch){
   self.route=verified_fedora.then_some(Side::Fedora);
  }
 }
 pub fn status(&self)->ObservedPolicy{
  ObservedPolicy{scope:self.scope.is_some(),route:self.route}
 }
}

#[test]
fn owner_generation_and_stale_evidence_are_fenced(){
 let mut p=ReadOnlyPolicy::default();
 p.scope(Some((":1.2",7)));
 p.playback(7,true);
 assert_eq!(p.status().route(),"fedora-airpods");
 assert_eq!(p.status().reason(),"explicit-intent-required");
 p.scope(None);
 p.playback(7,true);
 p.scope(Some((":1.2",7)));
 assert_eq!(p.status(),ObservedPolicy::UNKNOWN);
 p.scope(Some((":1.3",8)));
 p.playback(7,true);
 assert_eq!(p.status().reason(),"local-route-unobserved");
 p.playback(8,true);
 p.scope(Some((":1.4",8)));
 assert_eq!(p.status(),ObservedPolicy::UNKNOWN);
}
