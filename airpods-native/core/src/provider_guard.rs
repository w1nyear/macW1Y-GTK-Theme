//! Only the bus daemon is queried. A name owner is not proof of a live
//! provider, paired device, hardware, profile, route, or microphone state.
use crate::{c, g_dbus_connection_call_sync, tuple, vtext, DBUS, NONE, P, V};
use std::{ffi::CStr, ptr};

pub const FOREIGN_NAME:&str="io.github.Lucenx9.PlasmaPods";
pub const DBUS_PATH:&str="/org/freedesktop/DBus";

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum ProviderState { #[default] Unknown, Clear, Present }
impl ProviderState {
 pub fn label(self)->&'static str {match self{
  Self::Unknown=>"unknown",Self::Clear=>"clear",Self::Present=>"foreign-provider-present",
 }}
}

#[link(name="libgio-2.0.so.0",kind="dylib",modifiers="+verbatim")]
extern "C"{fn g_dbus_error_get_remote_error(error:P)->*mut std::ffi::c_char;}
#[link(name="libglib-2.0.so.0",kind="dylib",modifiers="+verbatim")]
extern "C"{fn g_error_free(error:P);fn g_free(p:P);}

pub fn unique(name:&str)->bool{
 name.strip_prefix(':').and_then(|s|s.split_once('.')).is_some_and(|(a,b)|
  [a,b].iter().all(|s|!s.is_empty()&&s.bytes().all(|x|x.is_ascii_digit())))
}
pub fn probe(bus:P)->ProviderState{
 if bus.is_null(){return ProviderState::Unknown}
 unsafe{
  let mut error=ptr::null_mut();
  let reply=V::new(g_dbus_connection_call_sync(bus,c(DBUS).as_ptr(),c(DBUS_PATH).as_ptr(),
    c(DBUS).as_ptr(),c("GetNameOwner").as_ptr(),tuple(&[vtext(FOREIGN_NAME)]),NONE,
    1,600,NONE,&mut error)); // G_DBUS_CALL_FLAGS_NO_AUTO_START
  if !error.is_null(){
   let remote=g_dbus_error_get_remote_error(error);
   let absent=!remote.is_null()&&CStr::from_ptr(remote).to_bytes()==b"org.freedesktop.DBus.Error.NameHasNoOwner";
   g_free(remote.cast());g_error_free(error);
   return if absent{ProviderState::Clear}else{ProviderState::Unknown};
  }
  let owned=reply.filter(|v|v.ty("(s)")).and_then(|v|v.child(0)).and_then(|v|v.text("s")).is_some_and(|p|unique(&p));
  if owned{ProviderState::Present}else{ProviderState::Unknown}
 }
}
