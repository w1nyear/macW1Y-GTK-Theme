//! Pure P0 arbitration. The production observer is not an intent provider.
use std::collections::BTreeSet;

#[derive(Debug,Clone,Copy,PartialEq,Eq)]
pub enum Side{Fedora,IPhone}
impl Side{
 pub fn label(self)->&'static str{match self{Self::Fedora=>"fedora",Self::IPhone=>"iphone"}}
 fn index(self)->usize{match self{Self::Fedora=>0,Self::IPhone=>1}}
}
#[derive(Debug,Clone,Copy,PartialEq,Eq)]
pub enum DemandKind{Media,Call}
#[derive(Debug,Clone,Copy,PartialEq,Eq)]
pub enum Loss{Suspend,Owner,Adapter}
#[derive(Debug,Clone,Copy,PartialEq,Eq)]
pub enum Event{
 Lease(u64,Side),
 Available(u64,Side,bool),
 /// Supplied only by an independently authorized/validated future provider.
 Start(u64,Side,DemandKind,u64),
 End(u64,Side,DemandKind,u64),
 /// An ordinary observed route is not operation acknowledgement.
 Observe(u64,Side),
 /// Verified outcome correlated to the proposal on this exact lease.
 Acknowledge(u64,u64,Side),
 Manual(u64,Side),
 Notify(u64,Side),
 Revoke(u64,Loss),
}
impl Event{
 fn generation(self)->u64{
  match self{Self::Lease(g,_)|Self::Available(g,_,_)|Self::Start(g,_,_,_)|Self::End(g,_,_,_)|
   Self::Observe(g,_)|Self::Acknowledge(g,_,_)|Self::Manual(g,_)|Self::Notify(g,_)|Self::Revoke(g,_)=>g}
 }
}
#[derive(Debug,Clone,Copy,PartialEq,Eq)]
pub enum Reason{Media,Call,Restore,Manual}
impl Reason{
 pub fn label(self)->&'static str{match self{Self::Media=>"media-demand",Self::Call=>"call-priority",Self::Restore=>"restore-prior",Self::Manual=>"manual-override"}}
}
#[derive(Debug,Clone,Copy,PartialEq,Eq)]
pub struct Proposal{pub generation:u64,pub operation:u64,pub target:Side,pub reason:Reason}
#[derive(Debug,Clone,Copy,PartialEq,Eq)]
pub enum Decision{None(&'static str),Propose(Proposal)}

#[derive(Default)]
pub struct Arbiter{highwater:u64,lease:Option<Lease>}
struct Lease{
 generation:u64,current:Side,available:[bool;2],manual:bool,op_seq:u64,
 media:[Option<u64>;2],calls:Vec<(u64,Side)>,seen:BTreeSet<u64>,
 pending:Option<Proposal>,prior:Option<(Side,u64)>,confirmed_call_route:Option<Side>,
}
impl Lease{
 fn new(generation:u64,current:Side)->Self{
  let mut available=[false;2];
  available[current.index()]=true;
  Self{generation,current,available,manual:false,op_seq:0,media:[None;2],calls:Vec::new(),
   seen:BTreeSet::new(),pending:None,prior:None,confirmed_call_route:None}
 }
 fn eligible(&self,side:Side)->bool{self.available[side.index()]}
 fn call(&self)->Option<Side>{self.calls.first().map(|(_,side)|*side)}
 fn suppress(&mut self){
  self.manual=true;self.pending=None;self.prior=None;self.confirmed_call_route=None;self.calls.clear();
 }
 fn propose(&mut self,target:Side,reason:Reason)->Decision{
  if !self.eligible(target){return Decision::None("target-unavailable")}
  if self.pending.is_some_and(|p|p.target==target&&p.reason==reason){return Decision::None("already-proposed")}
  if self.current==target{self.pending=None;return Decision::None("already-observed")}
  let Some(operation)=self.op_seq.checked_add(1) else{
   self.suppress();return Decision::None("operation-limit");
  };
  self.op_seq=operation;
  let proposal=Proposal{generation:self.generation,operation,target,reason};
  self.pending=Some(proposal);
  Decision::Propose(proposal)
 }
 fn remember_intent(&mut self,id:u64)->bool{
  id>0&&self.seen.len()<256&&self.seen.insert(id)
 }
 fn handle(&mut self,event:Event)->Decision{
  use Decision::None as Hold;
  match event{
   Event::Available(_,side,yes)=>{
    self.available[side.index()]=yes;
    if !yes{
     if self.pending.is_some_and(|p|p.target==side){self.pending=None;}
     if self.prior.is_some_and(|(p,_)|p==side){self.prior=None;}
     if self.confirmed_call_route==Some(side){self.confirmed_call_route=None;}
     self.media[side.index()]=None;
    }
    Hold("availability-updated")
   }
   Event::Observe(_,side)=>{
    if side==self.current{return Hold("unchanged-route")}
    if self.pending.is_some_and(|p|p.target==side)&&self.eligible(side){
     self.current=side;
     return Hold("observed-not-acknowledged")
    }
    self.suppress();self.current=side;
    Hold("external-route-override")
   }
   Event::Acknowledge(_,operation,side)=>{
    let Some(p)=self.pending.filter(|p|p.operation==operation&&p.target==side&&self.eligible(side))
      else{return Hold("unmatched-acknowledgement")};
    self.pending=None;
    self.current=side;
    if p.reason==Reason::Call&&self.call()==Some(side){self.confirmed_call_route=Some(side);}
    Hold("acknowledged")
   }
   Event::Manual(_,side)=>{
    let pending=self.pending.filter(|p|p.target==side&&p.reason==Reason::Manual);
    self.suppress();self.pending=pending;
    self.propose(side,Reason::Manual)
   }
   Event::Start(_,side,kind,id)=>{
    if self.manual{return Hold("manual-override-active")}
    if !self.remember_intent(id){return Hold("duplicate-or-invalid-demand")}
    match kind{
     DemandKind::Media=>{
      self.media[side.index()]=Some(id);
      if self.call().is_some(){return Hold("active-call")}
      self.propose(side,Reason::Media)
     }
     DemandKind::Call=>{
      if self.calls.len()>=16{self.suppress();return Hold("call-limit-manual-only")}
      if self.calls.is_empty(){
       self.prior=self.media[self.current.index()].filter(|_|self.eligible(self.current)).map(|id|(self.current,id));
       self.pending=None;self.confirmed_call_route=None;
      }
      self.calls.push((id,side));
      self.propose(self.call().unwrap(),Reason::Call)
     }
    }
   }
   Event::End(_,side,DemandKind::Media,id)=>{
    if self.media[side.index()]==Some(id){
     self.media[side.index()]=None;
     if self.pending.is_some_and(|p|p.target==side&&matches!(p.reason,Reason::Media|Reason::Restore)){self.pending=None;}
    }
    Hold("demand-ended")
   }
   Event::End(_,side,DemandKind::Call,id)=>{
    let Some(i)=self.calls.iter().position(|x|*x==(id,side)) else{return Hold("unknown-call")};
    self.calls.remove(i);
    if let Some(active)=self.call(){
     if self.pending.is_some_and(|p|p.reason==Reason::Call&&p.target!=active){self.pending=None;}
     return self.propose(active,Reason::Call)
    }
    self.pending=None;
    let prior=self.prior.take();
    let confirmed=self.confirmed_call_route.take();
    if confirmed==Some(self.current)&&self.eligible(self.current){
     if let Some((side,id))=prior.filter(|(side,id)|*side!=self.current&&self.eligible(*side)&&self.media[side.index()]==Some(*id)){
      let _=id;
      return self.propose(side,Reason::Restore)
     }
    }
    Hold("no-valid-restore")
   }
   Event::Notify(..)|Event::Lease(..)|Event::Revoke(..)=>unreachable!("dispatched by arbiter"),
  }
 }
}
impl Arbiter{
 pub fn handle(&mut self,event:Event)->Decision{
  use Decision::None as Hold;
  let g=event.generation();
  if let Event::Lease(_,side)=event{
   if g==0||g<=self.highwater{return Hold("stale-generation")}
   self.highwater=g;self.lease=Some(Lease::new(g,side));
   return Hold("lease-established")
  }
  if matches!(event,Event::Notify(..)){return Hold("notification-ignored")}
  let Some(lease)=self.lease.as_mut() else{return Hold("no-lease")};
  if lease.generation!=g{return Hold("stale-generation")}
  if matches!(event,Event::Revoke(..)){self.lease=None;return Hold("lease-revoked")}
  lease.handle(event)
 }
}
