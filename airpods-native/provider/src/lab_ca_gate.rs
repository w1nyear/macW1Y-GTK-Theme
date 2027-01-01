// SPDX-License-Identifier: AGPL-3.0-only
//! No device/host operations. Receipt means a newer accepted stock setting.
#[derive(Clone,Copy,Debug,Default,Eq,PartialEq)]
pub(crate) struct Report { pub epoch:u64,pub serial:u64,pub configured:Option<bool> }

pub(crate) fn setting(raw:&str)->Option<bool>{
    match raw {"on"=>Some(true),"off"=>Some(false),_=>None}
}
pub(crate) fn known(v:Option<u8>)->Option<bool>{
    match v {Some(0)=>Some(false),Some(1)=>Some(true),_=>None}
}
pub(crate) fn eligible(exact_model:bool,capable:bool,current:Option<bool>,pending:bool,wanted:bool)->bool{
    exact_model&&capable&&!pending&&current==Some(!wanted)
}
impl Report {
    pub(crate) fn observed(self,epoch:u64,previous:Option<bool>,reported:Option<bool>)->Self{
        if epoch==0||previous==reported{return self}
        let serial=if self.epoch==epoch {self.serial.checked_add(1)} else {Some(1)};
        serial.map(|serial|Self{epoch,serial,configured:reported}).unwrap_or_default()
    }
    pub(crate) fn confirms(self,epoch:u64,armed_after:u64,wanted:bool)->bool{
        epoch!=0&&self.epoch==epoch&&self.serial>armed_after&&self.configured==Some(wanted)
    }
}
#[cfg(test)]
mod tests{
 use super::*;
 #[test] fn exact_model_report_nonpending_and_not_already_desired(){
   assert!(eligible(true,true,Some(false),false,true));
   assert!(eligible(true,true,Some(true),false,false));
   for v in [eligible(false,true,Some(false),false,true),eligible(true,false,Some(false),false,true),
      eligible(true,true,None,false,true),eligible(true,true,Some(true),false,true),
      eligible(true,true,Some(false),true,true)]{assert!(!v);}
   assert_eq!(known(Some(2)),None); assert_eq!(setting("ON"),None);
 }
 #[test] fn queued_no_confirmation_fresh_reports_both_directions(){
   let first=Report::default().observed(7,None,Some(false));
   assert!(!first.confirms(7,first.serial,true));
   let unchanged=first.observed(7,Some(false),Some(false));
   assert_eq!(unchanged,first);
   let next=first.observed(7,Some(false),Some(true));
   assert!(next.confirms(7,first.serial,true));
   assert!(!next.confirms(7,next.serial,true));
   assert!(!next.confirms(8,first.serial,true));
   assert!(!next.confirms(7,first.serial,false));
   let back=next.observed(7,Some(true),Some(false));
   assert!(back.confirms(7,next.serial,false));
 }
}

#[derive(Clone,Eq,PartialEq)]
pub(crate) struct Context {
    pub device:String,pub adapter:String,pub bluez:String,pub epoch:u64,pub serial:u64,pub wanted:bool,
}
pub(crate) struct Ticket { context:Context, challenge:String, expires:u64 }
#[derive(Default)]
pub(crate) enum Ledger { #[default] Idle, Prepared(Ticket), InFlight, Uncertain }
impl Ledger {
    pub(crate) fn revoke_stale(&mut self,now:u64,live:Option<&Context>){
        if matches!(self,Self::Prepared(t) if now>=t.expires || live!=Some(&t.context)){
            *self=Self::Idle;
        }
    }
    pub(crate) fn prepare(&mut self,now:u64,context:Context,challenge:String)->bool{
        if !matches!(self,Self::Idle)||context.epoch==0{return false}
        let Some(expires)=now.checked_add(15_000)else{return false};
        *self=Self::Prepared(Ticket{context,challenge,expires});
        true
    }
    pub(crate) fn confirm(&mut self,now:u64,context:&Context,challenge:&str)->Option<u64>{
        self.revoke_stale(now,Some(context));
        if let Self::Prepared(t)=self{
            if t.challenge!=challenge{return None}
            let expiry=t.expires;
            *self=Self::InFlight;
            Some(expiry)
        }else{None}
    }
    pub(crate) fn prepared_setting(&self)->Option<bool>{
        if let Self::Prepared(t)=self{Some(t.context.wanted)}else{None}
    }
    pub(crate) fn cancel(&mut self,now:u64,context:&Context,challenge:&str)->bool{
        self.revoke_stale(now,Some(context));
        if matches!(self,Self::Prepared(t) if t.challenge==challenge){
            *self=Self::Idle;
            true
        }else{false}
    }
    pub(crate) fn complete(&mut self,confirmed:bool){
        if matches!(self,Self::InFlight){
            *self=if confirmed{Self::Idle}else{Self::Uncertain};
        }
    }
}

#[cfg(test)]
mod challenge_test {
    use super::*;
    fn context()->Context {
        Context{device:"exact-device".into(),adapter:"exact-adapter".into(),bluez:":1.8".into(),
                epoch:3,serial:4,wanted:true}
    }
    #[test]
    fn one_preparation_consumption_and_rearm_after_confirmation_only(){
        let mut l=Ledger::default();let c=context();
        assert!(l.prepare(100,c.clone(),"a".into()));
        assert!(!l.prepare(100,c.clone(),"b".into()));
        assert!(l.confirm(110,&c,"bad").is_none());
        assert_eq!(l.confirm(120,&c,"a"),Some(15100));
        assert!(l.confirm(130,&c,"a").is_none());
        assert!(!l.cancel(130,&c,"a"));
        assert!(!l.prepare(130,c.clone(),"b".into()));
        l.complete(true);
        let mut new=c.clone();new.serial=5;new.wanted=false;
        assert!(l.prepare(140,new.clone(),"b".into()));
        assert!(l.confirm(140,&new,"a").is_none());
        assert!(l.confirm(141,&new,"b").is_some());
        l.complete(false);
        assert!(!l.prepare(160,new,"c".into()));
    }
    #[test]
    fn cancel_and_expiry_and_binding_or_report_drift_revoke(){
        let c=context();
        let mut l=Ledger::default();
        assert!(l.prepare(100,c.clone(),"a".into()));
        assert!(l.cancel(101,&c,"a"));
        assert!(l.confirm(102,&c,"a").is_none());
        assert!(l.prepare(100,c.clone(),"b".into()));
        assert!(l.confirm(15100,&c,"b").is_none());
        for change in [Context{epoch:4,..c.clone()},Context{bluez:":1.9".into(),..c.clone()},
           Context{serial:5,..c.clone()},Context{wanted:false,..c.clone()},
           Context{device:"other".into(),..c.clone()},Context{adapter:"other".into(),..c.clone()}] {
            assert!(l.prepare(100,c.clone(),"x".into()));
            assert!(l.confirm(101,&change,"x").is_none());
            assert!(l.confirm(102,&c,"x").is_none());
        }
        assert!(l.prepare(100,c.clone(),"y".into()));l.revoke_stale(101,None);
        assert!(l.confirm(102,&c,"y").is_none());
    }
}
