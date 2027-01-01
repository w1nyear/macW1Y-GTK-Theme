//! Recovered-next read-only Handoff1 status from the exact Observer1 snapshot.
use crate::local_helper::Evidence;
use crate::provider_guard::ProviderState;
use airpods_phone_advisory_guard::Advisory;
use airpods_handoff_recovered::ObservedPolicy;
#[derive(Clone,Copy,Debug,Eq,PartialEq)]
pub struct HandoffStatus{available:bool,epoch:Option<u64>,local:Evidence}
pub const INTERFACE:&str="org.airpodsnative.Handoff1";
pub const PATH:&str="/org/airpodsnative/Handoff1";
impl HandoffStatus{
 pub const UNAVAILABLE:Self=Self{available:false,epoch:None,local:Evidence::UNKNOWN};
 pub fn observing(epoch:Option<u64>)->Self{Self{available:true,epoch,local:Evidence::UNKNOWN}}
 pub fn without_epoch(self)->Self{Self{epoch:None,local:Evidence::UNKNOWN,..self}}
 pub fn epoch(self)->Option<u64>{self.epoch}
 pub fn local(self)->Evidence{self.local}
 pub fn with_local(self,local:Evidence)->Self{
  Self{local:if self.epoch.is_some(){local}else{Evidence::UNKNOWN},..self}
 }
 pub fn json(self,policy:ObservedPolicy,phone:Advisory,source:&str,running:bool,provider:ProviderState,restart:bool)->String{
  let (epoch,attachment)=match self.epoch{
   Some(v)=>(format!(r#""{v}""#),"connected"),
   None=>("null".into(),"unknown"),
  };
  let admission=crate::reclaim_admission::block(self.epoch,running,self.local,phone).json();
  let (route,reason)=(policy.route(),policy.reason());
  let advisory=if phone.suppresses_future_autonomous_fedora_reclaim(){
    r#"{"verification":"reported-not-verified","origin":"configured-shortcut-report","suppresses_future_autonomous_reclaim":true}"#
  }else{"null"};
  format!(concat!(
   r#"{{"schema":1,"observer_available":{},"lease_epoch":{},"attachment":"{}","#,
   r#""local_playback":"{}","local_capture":"{}","local_communication":"{}","local_media_demand":"{media}","local_idle_view":"{idle_view}","#,
   r#""iphone_state":"unknown","route_plan":null,"policy":{{"mode":"read-only","#,
   r#""authorized_intent":false,"local_route":"{route}","reason":"{reason}"}},"phone_bluetooth_advisory":{advisory},"local_observation":{{"source":"{source}","helper_active":{running}}},"admission":{admission},"provider_guard":{{"status":"{provider}","cli_restart_required":{restart}}}}}"#),
   self.available,epoch,attachment,self.local.playback,self.local.capture,self.local.communication,route=route,reason=reason,media=self.local.media_demand.label(),idle_view=self.local.idle_view,advisory=advisory,source=source,running=running,admission=admission,provider=provider.label(),restart=restart)
 }
}

#[test]
fn attached_is_not_playback_or_permission(){
 let s=HandoffStatus::observing(Some(3));
 assert!(s.json(ObservedPolicy::UNKNOWN,Advisory::Absent,"off",false,ProviderState::Unknown,false).contains(r#""lease_epoch":"3","attachment":"connected""#));
 for key in ["local_playback","local_capture","local_communication","iphone_state","local_route"]{
  assert!(s.json(ObservedPolicy::UNKNOWN,Advisory::Absent,"off",false,ProviderState::Unknown,false).contains(&format!(r#""{key}":"unknown""#)));
 }
 assert!(s.json(ObservedPolicy::UNKNOWN,Advisory::Absent,"off",false,ProviderState::Unknown,false).contains(r#""route_plan":null"#));
 assert!(s.json(ObservedPolicy::UNKNOWN,Advisory::Absent,"off",false,ProviderState::Unknown,false).contains(r#""authorized_intent":false"#));
 assert!(s.without_epoch().json(ObservedPolicy::UNKNOWN,Advisory::Absent,"off",false,ProviderState::Unknown,false).contains(r#""lease_epoch":null,"attachment":"unknown""#));
}
