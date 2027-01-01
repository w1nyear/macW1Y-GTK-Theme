// SPDX-License-Identifier: AGPL-3.0-only
//! Fresh observation, never an action or per-ear identity inference.
const TTL_MS:u64=2000;
pub(crate) const UNKNOWN:(&str,&str,u8,u32)=("unknown","unknown",u8::MAX,u32::MAX);

#[derive(Clone,Copy,Eq,PartialEq)]
pub(crate) enum Position { In, Out, Case, Disconnected }
#[derive(Clone,Copy,Eq,PartialEq)]
pub(crate) struct Wear {
    epoch:u64, receipt_ms:u64, count:Option<u8>, positions:Option<[Position;2]>
}
impl Wear {
    pub(crate) fn changed(epoch:u64, receipt_ms:u64, model_is_a3047:bool, changed:bool,
               count:Option<u8>,positions:Option<[Position;2]>)->Option<Self>{
        (epoch>0 && model_is_a3047 && changed).then_some(Self{epoch,receipt_ms,count,positions})
    }
    pub(crate) fn snapshot(self,epoch:u64,now:u64)->(&'static str,&'static str,u8,u32){
        let Some(age)=now.checked_sub(self.receipt_ms) else{return UNKNOWN};
        if epoch!=self.epoch || age>=TTL_MS{return UNKNOWN}
        let (Some(count),Some(p))=(self.count,self.positions) else{return UNKNOWN};
        if count>2 || p.iter().filter(|x|**x==Position::In).count()!=count as usize{return UNKNOWN}
        // Primary/secondary roles can swap. Only symmetric directly-reported
        // states are invariant under that permutation. Case/disconnected are
        // not per-ear wear proof, and [in,out] does not establish either side.
        match p {
            [Position::In,Position::In]=>("in-ear","in-ear",count,age as u32),
            [Position::Out,Position::Out]=>("out","out",count,age as u32),
            _=>("unknown","unknown",count,age as u32),
        }
    }
}
pub(crate) fn boottime_ms()->Option<u64>{
    #[repr(C)]
    struct Timespec{sec:std::ffi::c_long,nsec:std::ffi::c_long}
    unsafe extern "C"{fn clock_gettime(clock:i32,t:*mut Timespec)->i32;}
    let mut t=Timespec{sec:0,nsec:0};
    if unsafe{clock_gettime(7,&mut t)}!=0 || t.sec<0 || !(0..1_000_000_000).contains(&t.nsec){return None}
    (t.sec as u64).checked_mul(1000)?.checked_add(t.nsec as u64/1_000_000)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn w(p:[Position;2],c:u8)->Wear{Wear::changed(4,1000,true,true,Some(c),Some(p)).unwrap()}
    #[test] fn symmetry_only(){
        assert_eq!(w([Position::In,Position::In],2).snapshot(4,1015),("in-ear","in-ear",2,15));
        assert_eq!(w([Position::Out,Position::Out],0).snapshot(4,1015),("out","out",0,15));
    }
    #[test] fn primary_role_swaps_never_guess_side(){
        for p in [[Position::In,Position::Out],[Position::Out,Position::In],
                  [Position::In,Position::Case],[Position::Disconnected,Position::In]] {
            assert_eq!(w(p,1).snapshot(4,1010),("unknown","unknown",1,10));
        }
        assert_eq!(w([Position::Case,Position::Disconnected],0).snapshot(4,1010),("unknown","unknown",0,10));
    }
    #[test] fn no_refresh_from_unrelated_or_repeated_reports(){
        assert!(Wear::changed(4,1500,true,false,Some(1),Some([Position::In,Position::Out])).is_none());
        assert!(Wear::changed(4,1500,false,true,Some(1),Some([Position::In,Position::Out])).is_none());
    }
    #[test] fn stale_rollback_wrong_epoch_malformed(){
        let x=w([Position::In,Position::Out],1);
        for (epoch,now) in [(4,999),(4,3000),(5,1001),(0,1001)] {assert_eq!(x.snapshot(epoch,now),UNKNOWN)}
        assert_eq!(w([Position::In,Position::Out],2).snapshot(4,1001),UNKNOWN);
        assert_eq!(Wear::changed(4,1000,true,true,Some(2),None).unwrap().snapshot(4,1100),UNKNOWN);
    }
}
