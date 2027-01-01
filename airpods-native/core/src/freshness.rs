//! Memory-only latest case reading. Authoritative identity only; never a device-name lookup.
use std::collections::BTreeMap;
use std::time::{Duration,Instant};
pub const TTL:Duration=Duration::from_secs(15*60);
#[derive(Clone,Debug,Eq,Ord,PartialEq,PartialOrd)]
pub struct Key {pub path:String,pub adapter:String,pub adapter_addr:String,pub device_addr:String}
#[derive(Default)]
pub struct Cache {owner:String,rows:BTreeMap<Key,(u8,Instant)>}
pub enum Case {Live(u8), PresentWithoutPercent, Missing, Ambiguous}
impl Cache {
 pub fn clear(&mut self){self.owner.clear();self.rows.clear()}
 pub fn owner(&mut self,owner:&str){
   if self.owner!=owner{self.clear();self.owner=owner.into()}
 }
 pub fn invalidate_path(&mut self,path:&str){
   self.rows.retain(|k,_|k.path!=path&&k.adapter!=path);
 }
 pub fn observed(&mut self,keys:&std::collections::BTreeSet<Key>,now:Instant){
   self.rows.retain(|k,v|keys.contains(k)&&now.saturating_duration_since(v.1)<TTL);
 }
 pub fn case(&mut self,key:&Key,case:Case,now:Instant)->Option<u8>{
   match case {
    Case::Live(v) if v<=100=>{self.rows.insert(key.clone(),(v,now));None}
    Case::PresentWithoutPercent=>None,
    Case::Missing=>self.rows.get(key).filter(|v|now.saturating_duration_since(v.1)<TTL).map(|v|v.0),
    _=>{self.rows.remove(key);None}
   }
 }
 pub fn expiry(&self,now:Instant)->Option<Duration>{
  self.rows.values().map(|v|TTL.saturating_sub(now.saturating_duration_since(v.1))).min()
 }
}
#[cfg(test)]
mod tests {
 use super::*;
 #[test]
 fn known_case_only_exact_epoch_and_ttl(){
  let now=Instant::now();let mut cache=Cache::default();
  let k=Key{path:"one".into(),adapter:"a".into(),adapter_addr:"AA".into(),device_addr:"BB".into()};
  let mut different=k.clone();different.adapter_addr="CC".into();
  cache.owner(":1.2");
  assert_eq!(cache.case(&k,Case::Live(0),now),None);
  assert_eq!(cache.case(&different,Case::Missing,now),None);
  assert_eq!(cache.case(&k,Case::PresentWithoutPercent,now),None);
  assert_eq!(cache.case(&k,Case::Missing,now),Some(0));
  assert_eq!(cache.case(&k,Case::Missing,now+TTL),None);
  cache.invalidate_path("a");
  assert_eq!(cache.case(&k,Case::Missing,now),None);
  cache.case(&k,Case::Live(32),now);
  cache.case(&k,Case::Ambiguous,now);
  assert_eq!(cache.case(&k,Case::Missing,now),None);
  cache.case(&k,Case::Live(78),now);
  cache.owner(":1.3");
  assert_eq!(cache.case(&k,Case::Missing,now),None);
 }
}
