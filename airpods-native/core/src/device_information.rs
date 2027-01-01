//! Passive DIS cache projection only. Never invoke GATT methods.
use super::{V,g_variant_get_byte};
use std::collections::BTreeSet;
const SERVICE: &str = "org.bluez.GattService1";
const CHAR: &str = "org.bluez.GattCharacteristic1";

fn uuid(s: &str, assigned: &str) -> bool {
    s.eq_ignore_ascii_case(&format!("0000{assigned}-0000-1000-8000-00805f9b34fb"))
}

#[derive(Clone, Copy)]
enum Kind { Model, Firmware }

fn field(value: &[u8], kind: Kind) -> Option<&str> {
    let text = std::str::from_utf8(value).ok()?;
    let digits = |s: &[u8]| !s.is_empty() && s.iter().all(u8::is_ascii_digit);
    let valid = match kind {
        Kind::Model => value.len() == 5 && value[0] == b'A' && digits(&value[1..]),
        Kind::Firmware => {
            // AirPods releases use forms like 7E93. Reject arbitrary device strings.
            let Some(i) = value.iter().position(u8::is_ascii_uppercase) else { return None };
            i <= 2 && digits(&value[..i]) && (1..=4).contains(&(value.len()-i-1))
                && digits(&value[i+1..])
        }
    };
    valid.then_some(text)
}

fn fields(records: &V, duplicates: &BTreeSet<String>, device: &str, model_only:bool) -> Option<(Option<String>,Option<String>)> {
    let entries = || (0..records.count()).filter_map(|i| {
        let entry = records.child(i)?;
        Some((entry.child(0)?.text("o")?, entry.child(1)?))
    });
    let mut services = entries().filter_map(|(path, props)| {
        let service = props.get(SERVICE)?;
        (service.field("Device","o").as_deref() == Some(device) &&
         service.field("UUID","s").is_some_and(|s| uuid(&s,"180a")))
         .then_some((path, service.truth("Primary")))
    });
    let (service, primary) = services.next()?;
    if !primary || services.next().is_some() || duplicates.contains(&service) { return None; }
    let get = |id: &str, kind| {
        let mut matches = entries().filter_map(|(path, props)| {
            let characteristic = props.get(CHAR)?;
            (characteristic.field("Service","o").as_deref() == Some(service.as_str()) &&
             characteristic.field("UUID","s").is_some_and(|s| uuid(&s,id)))
             .then_some((path,characteristic))
        });
        let (path, characteristic) = matches.next()?;
        if matches.next().is_some() || duplicates.contains(&path) {return None}
        // Only fetch Value for the two UUIDs above. Do not inspect serial or System ID.
        let value = characteristic.get("Value")?;
        if !value.ty("ay") || !(3..=7).contains(&value.count()) { return None; }
        let bytes: Vec<u8> = (0..value.count()).map(|i| {
            value.child(i).map(|v| unsafe { g_variant_get_byte(v.0) })
        }).collect::<Option<_>>()?;
        field(&bytes, kind).map(str::to_owned)
    };
    let model = get("2a24",Kind::Model);
    let firmware = if model_only{None}else{get("2a26",Kind::Firmware)};
    if model.is_none() && firmware.is_none() {return None}
    Some((model,firmware))
}
pub fn project(records:&V,duplicates:&BTreeSet<String>,device:&str)->Option<String>{
    let (model,firmware)=fields(records,duplicates,device,false)?;
    let as_json=|v:Option<String>|v.map(|s|format!(r#""{s}""#)).unwrap_or_else(||"null".into());
    Some(format!(r#"{{"source":"bluez-gatt-cache","model_number":{},"firmware_revision":{}}}"#,
        as_json(model),as_json(firmware)))
}
pub fn is_a3047(records:&V,device:&str)->bool{
    fields(records,&BTreeSet::new(),device,true).and_then(|f|f.0).as_deref()==Some("A3047")
}

// Missing is not the same as malformed, conflicting or ambiguous.
pub fn no_model_evidence(records:&V,device:&str)->bool {
 let entries=||(0..records.count()).filter_map(|i|records.child(i)?.child(1));
 let mut services=Vec::new();
 for i in 0..records.count(){
  let Some(entry)=records.child(i) else{return false};
  let Some(v)=entry.child(1).and_then(|x|x.get(SERVICE)) else{continue};
  if v.field("Device","o").as_deref()==Some(device)&&v.field("UUID","s").is_some_and(|id|uuid(&id,"180a")){
   let Some(path)=entry.child(0).and_then(|p|p.text("o"))else{return false};
   if !v.truth("Primary")||!services.is_empty(){return false}
   services.push(path);
  }
 }
 let Some(service)=services.first()else{return true};
 let mut matches=0;
 for c in entries().filter_map(|p|p.get(CHAR)){
  if c.field("Service","o").as_ref()==Some(service)&&c.field("UUID","s").is_some_and(|id|uuid(&id,"2a24")){
   matches+=1;
   if matches>1||c.get("Value").is_some(){return false}
  }
 }
 true
}

pub fn is_a3047_9b47(records:&V,device:&str)->bool{
    fields(records,&BTreeSet::new(),device,false)==Some((Some("A3047".into()),Some("9B47".into())))
}

#[test]
fn only_bounded_product_not_identifying_text() {
    assert_eq!(field(b"A3047",Kind::Model),Some("A3047"));
    assert_eq!(field(b"7E93",Kind::Firmware),Some("7E93"));
    for bytes in [b"SERIAL-PRIVATE".as_slice(), b"01:23:45:67:89:AB", b"\"7E93", b"7E93\0",b"7E93\n",b"\xff",b"7e93"] {
        assert_eq!(field(bytes,Kind::Model),None);
        assert_eq!(field(bytes,Kind::Firmware),None);
    }
}
