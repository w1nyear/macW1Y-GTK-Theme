// SPDX-License-Identifier: AGPL-3.0-only
//! Pure user-confirmation and stock-report fence for scoped listening changes.
#[derive(Clone,Copy,Default,Eq,PartialEq)]
pub(crate) struct Report { pub epoch:u64,pub serial:u64,pub mode:Option<u8>, pub stamp:u64 }
impl Report {
    pub fn observe(&mut self,epoch:u64,mode:Option<u8>,stamp:u64){
        let serial=if self.epoch==epoch { self.serial.checked_add(1) } else { Some(1) };
        *self=Self{epoch,serial:serial.unwrap_or(u64::MAX),
            mode:mode.filter(|v|epoch!=0&&stamp!=0&&serial.is_some()&&(1..=4).contains(v)),stamp};
    }
    pub fn fresh(self,now:u64)->bool{
        self.mode.is_some()&&self.epoch!=0&&self.serial!=0&&self.stamp!=0&&
            now.checked_sub(self.stamp).is_some_and(|age| age<=30_000)
    }
    pub fn confirms(self,ctx:&Context,now:u64)->bool{
        self.fresh(now)&&self.epoch==ctx.epoch&&self.serial>ctx.serial&&self.mode==Some(ctx.wanted)
    }
}
#[derive(Clone,Eq,PartialEq)]
pub(crate) struct Context {
    pub device:String,pub adapter:String,pub bluez:String,pub epoch:u64,pub serial:u64,pub wanted:u8,
}
pub(crate) struct Ticket { context:Context, challenge:String, expires:u64 }
#[derive(Default)]
pub(crate) enum Ledger { #[default] Idle, Prepared(Ticket), InFlight, Uncertain }
impl Ledger {
    pub fn revoke_stale(&mut self,now:u64,live:Option<&Context>){
        if matches!(self,Self::Prepared(t) if now>=t.expires || live!=Some(&t.context)){
            *self=Self::Idle;
        }
    }
    pub fn prepare(&mut self,now:u64,context:Context,challenge:String)->bool{
        if !matches!(self,Self::Idle)||context.epoch==0||context.serial==0{return false}
        let Some(expires)=now.checked_add(15_000)else{return false};
        *self=Self::Prepared(Ticket{context,challenge,expires});
        true
    }
    pub fn confirm(&mut self,now:u64,context:&Context,challenge:&str)->Option<u64>{
        self.revoke_stale(now,Some(context));
        if let Self::Prepared(t)=self{
            if t.challenge!=challenge{return None}
            let expiry=t.expires;*self=Self::InFlight;Some(expiry)
        }else{None}
    }
    pub fn wanted(&self)->Option<u8>{
        if let Self::Prepared(t)=self{Some(t.context.wanted)}else{None}
    }
    pub fn cancel(&mut self,now:u64,context:&Context,challenge:&str)->bool{
        self.revoke_stale(now,Some(context));
        if matches!(self,Self::Prepared(t) if t.challenge==challenge){
            *self=Self::Idle;true
        }else{false}
    }
    pub fn complete(&mut self,confirmed:bool){
        if matches!(self,Self::InFlight){*self=if confirmed{Self::Idle}else{Self::Uncertain};}
    }
}

#[cfg(test)]
mod tests {
 use super::*;
 fn context()->Context{Context{device:"d".into(),adapter:"a".into(),bluez:":1.3".into(),epoch:2,serial:9,wanted:2}}
 #[test]
 fn exact_report_and_fresh_clock(){
   let c=context();let mut r=Report{epoch:2,serial:9,mode:Some(3),stamp:10};
   assert!(!r.confirms(&c,12));
   r.observe(2,Some(2),13);assert!(r.confirms(&c,13));assert!(!r.confirms(&c,30_014));
   r.observe(2,None,14);assert!(!r.confirms(&c,14));r.observe(3,Some(2),15);assert!(!r.confirms(&c,15));
 }
 #[test]
 fn single_prepared_stale_cancel_rearm_only_after_true_then_lock(){
   let mut l=Ledger::default(); let c=context();
   assert!(l.prepare(100,c.clone(),"a".into()));assert!(!l.prepare(101,c.clone(),"b".into()));
   assert!(!l.cancel(103,&c,"bad"));assert!(l.cancel(104,&c,"a"));assert!(l.confirm(105,&c,"a").is_none());
   assert!(l.prepare(100,c.clone(),"b".into()));assert!(l.confirm(15_100,&c,"b").is_none());
   assert!(l.prepare(100,c.clone(),"c".into()));assert!(l.confirm(102,&Context{serial:10,..c.clone()},"c").is_none());
   assert!(l.prepare(100,c.clone(),"d".into()));assert!(l.confirm(103,&c,"d").is_some());
   assert!(l.confirm(104,&c,"d").is_none());assert!(!l.prepare(104,c.clone(),"e".into()));l.complete(true);
   let next=Context{serial:10,wanted:3,..c};
   assert!(l.prepare(105,next.clone(),"e".into()));assert!(l.confirm(106,&next,"e").is_some());
   l.complete(false);assert!(!l.prepare(110,next,"f".into()));
 }
}
