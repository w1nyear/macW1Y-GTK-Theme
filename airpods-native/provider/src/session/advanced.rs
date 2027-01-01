// SPDX-License-Identifier: AGPL-3.0-only
use super::{App, Link};
use tokio::{sync::{mpsc,oneshot}, time::{timeout,Duration,Instant}};
use zbus::{Connection,message::Header,fdo};
use std::collections::BTreeMap;

const KEYS: &[&str]=&["microphone","one","personal","press","hold","swipe","swipeInterval","calls","chime","level","stem"];
pub(super) struct Request {
    key:String, old:u8, new:u8, sender:String, deadline:Instant,
    reply:oneshot::Sender<String>
}
pub(super) struct Controls(pub mpsc::Sender<Request>);
async fn shell(bus:&Connection, sender:&str)->bool {
    let Ok(proxy)=fdo::DBusProxy::new(bus).await else{return false};
    proxy.get_name_owner("org.gnome.Shell".try_into().unwrap()).await
        .is_ok_and(|owner|owner.as_str()==sender)
}
#[zbus::interface(name="org.airpodsnative.Controls1")]
impl Controls {
    async fn route_audio(&self, local:bool, #[zbus(header)] header:Header<'_>)->bool {
        let Some(sender)=header.sender() else{return false};
        self.query("route-audio".into(),0,u8::from(local),sender.as_str().into()).await=="sent"
    }

    async fn settings(&self)->String {
        self.query(String::new(),0,0,String::new()).await
    }
    async fn change(&self,key:&str,old:u8,new:u8,#[zbus(connection)] bus:&Connection,
                    #[zbus(header)] header:Header<'_>)->bool {
        let Some(sender)=header.sender() else{return false};
        if !KEYS.contains(&key)||old==new||!shell(bus,sender.as_str()).await{return false}
        self.query(key.into(),old,new,sender.as_str().into()).await=="sent"
    }
}
impl Controls {
    async fn query(&self,key:String,old:u8,new:u8,sender:String)->String {
        let (reply,response)=oneshot::channel();
        let deadline=Instant::now()+Duration::from_millis(1200);
        if self.0.try_send(Request{key,old,new,sender,deadline,reply}).is_err(){return String::new()}
        tokio::time::timeout_at(deadline,response).await.ok().and_then(Result::ok).unwrap_or_default()
    }
}
impl App<'_>{
    pub(super) async fn advanced(&mut self,r:Request,link:&Link){
        let d=&self.state.session.device;
        let Some(binding)=self.state.lab_binding.as_ref() else{return};
        let addr=link.device.address().to_string();
        let adapter=format!("/org/bluez/{}",link.device.adapter_name());
        let device=format!("{adapter}/dev_{}",addr.replace(':',"_"));
        if self.state.session.status!="ready" || !d.model.is_some_and(|m|m.number=="A3047")
            || binding.check(&device,&adapter).is_none() || r.reply.is_closed(){return}
        if r.key == "route-audio" {
            if self.state.microphone.requested() || self.state.session.pending_mode().is_some() {return}
            let Ok(observer)=std::env::var("PLASMAPODS_LAB_BINDING_CALLER") else{return};
            let valid = async {
                let Ok(proxy)=fdo::DBusProxy::new(self.bus).await else{return false};
                let Ok(owner)=proxy.get_name_owner("org.airpodsnative.Output1".try_into().unwrap()).await else{return false};
                owner.as_str()==r.sender && crate::ipc::lab_listening_write_ipc::scoped_live(
                    self.bus,&observer,binding.owner(),&device,&adapter).await
            };
            if !timeout(Duration::from_millis(500),valid).await.unwrap_or(false)
                || Instant::now()>=r.deadline || r.reply.is_closed() {return}
            let packet = [4,0,4,0,9,0,6,r.new,0,0,0];
            if matches!(tokio::time::timeout_at(r.deadline,link.send(&packet)).await, Ok(Ok(()))) {
                let _=r.reply.send("sent".into());
            }
            return
        }
        let mut current=BTreeMap::new();
        for &key in KEYS {
            if !d.supports(key) || d.pending_edits.control(key).is_some(){continue}
            if key=="stem"{current.insert(key,u8::from(d.stem));}
            else if let Some(&v)=d.settings.get(key){current.insert(key,v);}
            else if key=="microphone"{current.insert(key,u8::MAX);}
        }
        if r.key.is_empty(){
            let _=r.reply.send(serde_json::to_string(&current).unwrap_or_default());
            return
        }
        if current.get(r.key.as_str())!=Some(&r.old)||self.state.microphone.requested()
            || self.state.session.pending_mode().is_some()||d.command(&r.key,r.new).is_none(){return}
        let Ok(observer)=std::env::var("PLASMAPODS_LAB_BINDING_CALLER") else{return};
        let valid=async{
            crate::ipc::lab_listening_write_ipc::scoped_live(self.bus,&observer,binding.owner(),&device,&adapter).await
                && shell(self.bus,&r.sender).await
        };
        if !timeout(Duration::from_millis(600),valid).await.unwrap_or(false)
            ||Instant::now()>=r.deadline||r.reply.is_closed(){return}
        if self.control(&r.key,r.new,Some(link)).await.is_ok(){
            let _=r.reply.send("sent".into());
        }
    }
}
