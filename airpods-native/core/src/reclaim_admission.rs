//! Read-only subset of the reclaim admission gate: the monitor has no
//! independently authorized intent, trusted remote-idle input, or lease timer.
use crate::local_helper::Evidence;
use airpods_phone_advisory_guard::Advisory;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Capture { Active, NotObserved, Unknown, Contradictory }
impl Capture {
 fn label(self)->&'static str { match self {
  Self::Active=>"active", Self::NotObserved=>"not-observed",
  Self::Unknown=>"unknown", Self::Contradictory=>"contradictory",
 }}
 fn from_exact(value: Evidence)->Self {
  // The bound observer reports communication only when a same-pair capture
  // and related client are verified. A role alone is not call or capture proof.
  if value.communication=="observed"&&value.capture!="same-pair" {return Self::Contradictory}
  match value.capture {
   "same-pair"=>Self::Active,
   "none"|"other"=>Self::NotObserved,
   _=>Self::Unknown,
  }
 }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Reason { LocalCaptureActive, ContradictoryLocalEvidence, PhoneAdvisory, NoExactPair, LocalEvidenceUnknown, RemoteUnknown }
impl Reason {
 fn label(self)->&'static str { match self {
  Self::LocalCaptureActive=>"local-capture-active",
  Self::ContradictoryLocalEvidence=>"contradictory-local-evidence",
  Self::PhoneAdvisory=>"fresh-unverified-phone-advisory",
  Self::NoExactPair=>"no-exact-pair",
  Self::LocalEvidenceUnknown=>"local-evidence-unknown",
  Self::RemoteUnknown=>"remote-state-unknown",
 }}
}
pub struct Blocked { capture: Capture, reason: Reason }
pub fn block(epoch: Option<u64>, running: bool, evidence: Evidence, advisory: Advisory)->Blocked {
 let capture=if epoch.is_some()&&running {Capture::from_exact(evidence)} else {Capture::Unknown};
 let reason=match capture {
  Capture::Active=>Reason::LocalCaptureActive,
  Capture::Contradictory=>Reason::ContradictoryLocalEvidence,
  _ if advisory.suppresses_future_autonomous_fedora_reclaim()=>Reason::PhoneAdvisory,
  _ if epoch.is_none()=>Reason::NoExactPair,
  Capture::Unknown=>Reason::LocalEvidenceUnknown,
  Capture::NotObserved=>Reason::RemoteUnknown,
 };
 Blocked {capture,reason}
}
impl Blocked {
 pub fn json(&self)->String{
  format!(r#"{{"automatic_fedora_reclaim":"blocked","reason":"{}","local_capture_protection":"{}","manual_session":"independent-review-required"}}"#,
          self.reason.label(),self.capture.label())
 }
}

#[test]
fn exact_capture_only_protects_even_without_playback_or_communication_role() {
 let capture=Evidence{playback:"none",capture:"same-pair",communication:"unknown",..Evidence::UNKNOWN};
 let b=block(Some(1),true,capture,Advisory::Absent);
 assert_eq!((b.reason,b.capture),(Reason::LocalCaptureActive,Capture::Active));
 for (epoch,running) in [(None,true),(Some(1),false)] {
  assert_eq!(block(epoch,running,capture,Advisory::Absent).capture,Capture::Unknown);
 }
}
#[test]
fn role_inconsistent_with_capture_fails_closed() {
 let e=Evidence{playback:"airpods",capture:"none",communication:"observed",..Evidence::UNKNOWN};
 assert_eq!(block(Some(1),true,e,Advisory::Absent).reason,Reason::ContradictoryLocalEvidence);
}
#[test]
fn playback_does_not_imply_remote_idle_and_report_expiry_does_not_change_that() {
 let e=Evidence{playback:"airpods",capture:"none",communication:"unknown",..Evidence::UNKNOWN};
 assert_eq!(block(Some(1),true,e,Advisory::ReportedNotVerified).reason,Reason::PhoneAdvisory);
 assert_eq!(block(Some(1),true,e,Advisory::Absent).reason,Reason::RemoteUnknown);
 assert_eq!(block(Some(1),true,Evidence::UNKNOWN,Advisory::Absent).reason,Reason::LocalEvidenceUnknown);
}
