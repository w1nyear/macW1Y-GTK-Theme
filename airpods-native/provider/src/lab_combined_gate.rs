// SPDX-License-Identifier: AGPL-3.0-only
//! One shared protocol fence for two independently typed private setting APIs.
use std::{marker::PhantomData,sync::{Arc,Mutex,MutexGuard,PoisonError}};
use super::{lab_ca_gate,lab_listening_action};
#[derive(Clone,Copy,Eq,PartialEq)]
pub(crate) enum Kind {Ca,Listening}
#[derive(Clone,Eq,PartialEq)]
pub(crate) enum Key {Ca(lab_ca_gate::Context),Listening(lab_listening_action::Context)}
impl Key{
    fn kind(&self)->Kind{match self{Self::Ca(_)=>Kind::Ca,Self::Listening(_)=>Kind::Listening}}
    fn valid(&self)->bool{match self{
        Self::Ca(x)=>x.epoch!=0&&x.serial!=0,
        Self::Listening(x)=>x.epoch!=0&&x.serial!=0,
    }}
}
pub(crate) trait Context: Sized {
    type Wanted:Copy;
    const KIND:Kind;
    fn key(&self)->Key;
    fn wanted(k:&Key)->Option<Self::Wanted>;
}
impl Context for lab_ca_gate::Context{
    type Wanted=bool;const KIND:Kind=Kind::Ca;
    fn key(&self)->Key{Key::Ca(self.clone())}
    fn wanted(k:&Key)->Option<bool>{if let Key::Ca(x)=k{Some(x.wanted)}else{None}}
}
impl Context for lab_listening_action::Context{
    type Wanted=u8;const KIND:Kind=Kind::Listening;
    fn key(&self)->Key{Key::Listening(self.clone())}
    fn wanted(k:&Key)->Option<u8>{if let Key::Listening(x)=k{Some(x.wanted)}else{None}}
}

struct Ticket{key:Key,challenge:String,expires:u64}
#[derive(Default)]
enum State{#[default]Idle,Prepared(Ticket),InFlight(Kind),Uncertain}
#[derive(Default)]
pub(crate) struct Shared(Arc<Mutex<State>>);
impl Shared{
    pub(crate) fn handle<T:Context>(&self)->Handle<T>{Handle(self.0.clone(),PhantomData)}
}
pub(crate) struct Handle<T:Context>(Arc<Mutex<State>>,PhantomData<T>);
impl<T:Context> Handle<T>{
    pub(crate) fn lock(&self)->Result<Guard<'_,T>,PoisonError<()>>{
        self.0.lock().map(|x|Guard(x,PhantomData)).map_err(|_|PoisonError::new(()))
    }
}
pub(crate) struct Guard<'a,T:Context>(MutexGuard<'a,State>,PhantomData<T>);
impl<T:Context> Guard<'_,T>{
    pub(crate) fn revoke_stale(&mut self,now:u64,live:Option<&T>){
        if matches!(&*self.0,State::Prepared(t) if
            (now!=u64::MAX&&now>=t.expires)||(t.key.kind()==T::KIND&&live.map(Context::key).as_ref()!=Some(&t.key))){
            *self.0=State::Idle;
        }
    }
    pub(crate) fn prepare(&mut self,now:u64,context:T,challenge:String)->bool{
        if !matches!(*self.0,State::Idle){return false}
        let key=context.key();let Some(expires)=now.checked_add(15_000)else{return false};
        if !key.valid(){return false}
        *self.0=State::Prepared(Ticket{key,challenge,expires});true
    }
    pub(crate) fn confirm(&mut self,now:u64,context:&T,challenge:&str)->Option<u64>{
        self.revoke_stale(now,Some(context));
        if let State::Prepared(t)=&*self.0 {
            if t.key!=context.key()||t.challenge!=challenge{return None}
            let expiry=t.expires;*self.0=State::InFlight(T::KIND);Some(expiry)
        }else{None}
    }
    pub(crate) fn cancel(&mut self,now:u64,context:&T,challenge:&str)->bool{
        self.revoke_stale(now,Some(context));
        if matches!(&*self.0,State::Prepared(t) if t.key==context.key()&&t.challenge==challenge){
            *self.0=State::Idle;true
        }else{false}
    }
    pub(crate) fn wanted(&self)->Option<T::Wanted>{
        if let State::Prepared(t)=&*self.0{T::wanted(&t.key)}else{None}
    }
    pub(crate) fn prepared_setting(&self)->Option<T::Wanted>{self.wanted()}
    pub(crate) fn complete(&mut self,confirmed:bool){
        if matches!(&*self.0,State::InFlight(k) if *k==T::KIND){
            *self.0=if confirmed{State::Idle}else{State::Uncertain};
        }
    }
}

#[cfg(test)]
mod tests{
    use super::*;
    fn ca()->lab_ca_gate::Context{
        lab_ca_gate::Context{epoch:3,serial:8,wanted:true,device:"d".into(),adapter:"a".into(),bluez:":1.9".into()}
    }
    fn anc()->lab_listening_action::Context{
        lab_listening_action::Context{epoch:3,serial:9,wanted:2,device:"d".into(),adapter:"a".into(),bluez:":1.9".into()}
    }
    #[test]
    fn single_cross_kind_ticket_cancel_replay_and_later_confirmed_action(){
        let shared=Shared::default();
        let c=shared.handle::<lab_ca_gate::Context>();let a=shared.handle::<lab_listening_action::Context>();
        assert!(c.lock().unwrap().prepare(100,ca(),"c".into()));
        a.lock().unwrap().revoke_stale(u64::MAX,None);
        a.lock().unwrap().revoke_stale(101,Some(&anc()));
        assert!(!a.lock().unwrap().prepare(101,anc(),"a".into()));
        assert!(!a.lock().unwrap().cancel(101,&anc(),"c"));
        assert!(a.lock().unwrap().confirm(101,&anc(),"c").is_none());
        assert!(c.lock().unwrap().cancel(102,&ca(),"c"));
        assert!(c.lock().unwrap().confirm(103,&ca(),"c").is_none());
        assert!(a.lock().unwrap().prepare(104,anc(),"a".into()));
        assert!(a.lock().unwrap().confirm(105,&anc(),"a").is_some());
        c.lock().unwrap().complete(true); // wrong kind cannot open the gate
        assert!(!c.lock().unwrap().prepare(106,ca(),"c2".into()));
        let mut report=lab_listening_action::Report::default();
        report.observe(3,Some(3),106);
        for tick in 107..=115{report.observe(3,Some(2),tick);}
        assert!(report.confirms(&anc(),115));a.lock().unwrap().complete(true);
        assert!(c.lock().unwrap().prepare(116,ca(),"c2".into()));
        assert!(c.lock().unwrap().confirm(117,&ca(),"c").is_none());
        assert!(c.lock().unwrap().confirm(118,&ca(),"c2").is_some());
    }
    #[test]
    fn uncertainty_and_expiry_apply_across_both_kinds(){
        let shared=Shared::default();
        let c=shared.handle::<lab_ca_gate::Context>();let a=shared.handle::<lab_listening_action::Context>();
        assert!(c.lock().unwrap().prepare(100,ca(),"old".into()));
        a.lock().unwrap().revoke_stale(15100,Some(&anc()));
        assert!(a.lock().unwrap().prepare(15101,anc(),"a".into()));
        assert!(a.lock().unwrap().confirm(15101,&anc(),"a").is_some());
        a.lock().unwrap().complete(false);
        assert!(!c.lock().unwrap().prepare(15102,ca(),"x".into()));
        assert!(!a.lock().unwrap().prepare(15102,anc(),"y".into()));
        assert!(!c.lock().unwrap().cancel(15102,&ca(),"old"));
    }
    #[test]
    fn concurrent_prepares_cannot_both_obtain_a_ticket(){
        let shared=Shared::default();let c=shared.handle::<lab_ca_gate::Context>();
        let a=shared.handle::<lab_listening_action::Context>();
        std::thread::scope(|s|{
            let p=s.spawn(||c.lock().unwrap().prepare(100,ca(),"c".into()));
            let q=s.spawn(||a.lock().unwrap().prepare(100,anc(),"a".into()));
            assert_ne!(p.join().unwrap(),q.join().unwrap());
        });
    }
}
