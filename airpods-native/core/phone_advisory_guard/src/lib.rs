//! Narrow candidate for reviewed, read-only integration. No filesystem, events or route execution.
const MAX_FRAME:usize=2048;
const MAX_TTL_MS:u64=30_000;
#[derive(Debug,Clone,Copy,Default,Eq,PartialEq)]
pub enum Advisory{#[default] Absent,ReportedNotVerified}
impl Advisory{
 pub fn suppresses_future_autonomous_fedora_reclaim(self)->bool{self==Self::ReportedNotVerified}
}

#[derive(Clone,Copy,Debug,Eq,PartialEq)]
pub struct FreshAdvisory{deadline_ms:u64}
impl FreshAdvisory{
 pub fn deadline_ms(self)->u64{self.deadline_ms}
 pub fn status(self)->Advisory{
  if read_boottime().is_some_and(|now|now<self.deadline_ms){Advisory::ReportedNotVerified}
  else{Advisory::Absent}
 }
}
/// Same strict parser, with absolute private scheduling deadline attached.
pub fn deadline_of_verified_snapshot(record:&[u8])->Option<FreshAdvisory>{
    Some(FreshAdvisory{deadline_ms:valid_until(record,read_boottime()?)?})
}

/// A future reader must first verify exact private path ownership/mode, read
/// bound and current file. This validates the immutable snapshot only.
/// Internally samples Linux BOOTTIME, never takes a caller's timestamp.
pub fn review_verified_snapshot(record:&[u8])->Advisory{
    read_boottime().map_or(Advisory::Absent,|time|review_at(record,time))
}
#[repr(C)]
struct Timespec{sec:std::ffi::c_long,nsec:std::ffi::c_long}
extern "C"{fn clock_gettime(clock:i32,out:*mut Timespec)->i32;}
fn read_boottime()->Option<u64>{
 let mut ts=Timespec{sec:0,nsec:0};
 if unsafe{clock_gettime(7,&mut ts)}!=0||ts.sec<0||!(0..1_000_000_000).contains(&ts.nsec){return None}
 (ts.sec as u64).checked_mul(1000)?.checked_add(ts.nsec as u64/1_000_000)
}
fn review_at(record:&[u8],boottime_ms:u64)->Advisory{
 valid_until(record,boottime_ms).map_or(Advisory::Absent,|_|Advisory::ReportedNotVerified)
}
fn valid_until(record:&[u8],boottime_ms:u64)->Option<u64>{
  if record.len()>MAX_FRAME{return None}
  let body=std::str::from_utf8(record).ok()?.trim().strip_prefix('{')?.strip_suffix('}')?;
  let mut field:[Option<&str>;5]=[None;5];
  for pair in body.split(','){
   let (key,value)=pair.split_once(':')?;
   let index=match key.trim(){
    r#""schema""#=>0,r#""kind""#=>1,r#""origin""#=>2,r#""issued""#=>3,r#""expires""#=>4,_=>return None,
   };
   if field[index].replace(value.trim()).is_some(){return None}
  }
  if field[0]?!="1"||field[1]?!=r#""phone-bluetooth-connected""#||field[2]?!=r#""configured-shortcut-report""#{return None}
  fn number(s:&str)->Option<u64>{
   let n=s.parse::<u64>().ok()?;
   (n.to_string()==s).then_some(n)
  }
  let issued=number(field[3]?)?;
  let expires=number(field[4]?)?;
  if expires.checked_sub(issued)?>MAX_TTL_MS||boottime_ms<issued||boottime_ms>=expires{return None}
  Some(expires)
}

#[test]
fn exact_record_is_negative_policy_only_and_expires(){
 let valid=br#"{"schema":1,"kind":"phone-bluetooth-connected","origin":"configured-shortcut-report","issued":100,"expires":30100}"#;
 assert!(!review_at(valid,99).suppresses_future_autonomous_fedora_reclaim());
 assert!(review_at(valid,100).suppresses_future_autonomous_fedora_reclaim());
 assert_eq!(review_at(valid,30099),Advisory::ReportedNotVerified);
 assert_eq!(review_at(valid,30100),Advisory::Absent);
}
#[test]
fn no_challenge_call_injection_duplicates_or_oversize(){
 for test in [
  br#"{"schema":1,"kind":"phone-call","origin":"configured-shortcut-report","issued":100,"expires":101}"#.as_slice(),
  br#"{"schema":1,"kind":"phone-bluetooth-connected","origin":"configured-shortcut-report","issued":100,"expires":30101}"#,
  br#"{"schema":1,"schema":1,"kind":"phone-bluetooth-connected","origin":"configured-shortcut-report","issued":100,"expires":101}"#,
  br#"{"schema":1,"kind":"phone-bluetooth-connected","origin":"configured-shortcut-report","issued":100,"expires":101,"nonce":"x"}"#,
  &[b'x';MAX_FRAME+1],
 ]{assert_eq!(review_at(test,100),Advisory::Absent);}
}
