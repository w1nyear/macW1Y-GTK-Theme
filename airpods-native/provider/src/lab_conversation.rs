// SPDX-License-Identifier: AGPL-3.0-only
//! Private observation of exact model capability and stock reported setting.
//! Active speech is not independently available; never derive it from volume.
#[derive(Clone,Copy,Debug,Default,PartialEq,Eq)]
pub(crate) struct Conversation {
    capable:bool,
    configured:Option<bool>,
}
impl Conversation {
    pub(crate) fn project(model:Option<&str>,supported:bool,reported:Option<u8>,pending:bool)->Self{
        if model!=Some("A3047") || !supported{return Self::default()}
        let configured=if pending {None}else{match reported{Some(0)=>Some(false),Some(1)=>Some(true),_=>None}};
        Self{capable:true,configured}
    }
    #[cfg(feature = "lab-ca-write")]
    pub(crate) fn confirms(self,wanted:bool)->bool {self.capable&&self.configured==Some(wanted)}
    pub(crate) fn output(self,epoch:u64)->(u64,String,String,String){
        let observed=epoch!=0 && self.capable;
        let capability=if observed {"supported"}else{"unknown"};
        let setting=if observed {match self.configured{Some(true)=>"on",Some(false)=>"off",None=>"unknown"}}
                    else{"unknown"};
        (epoch,capability.into(),setting.into(),"unknown".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn exact_capability_without_report_is_not_enabled(){
        let v=Conversation::project(Some("A3047"),true,None,false).output(42);
        assert_eq!(v,(42,"supported".into(),"unknown".into(),"unknown".into()));
    }
    #[test] fn reported_setting_does_not_imply_active_or_inactive(){
        for (flag,value) in [(0,"off"),(1,"on")] {
            let v=Conversation::project(Some("A3047"),true,Some(flag),false).output(42);
            assert_eq!(v,(42,"supported".into(),value.into(),"unknown".into()));
        }
    }
    #[test] fn pending_and_invalid_readings_are_unknown(){
        for (reading,pending) in [(Some(0),true),(Some(1),true),(Some(2),false),(Some(255),false)]{
            let v=Conversation::project(Some("A3047"),true,reading,pending).output(42);
            assert_eq!(v.2,"unknown");
        }
    }
    #[test] fn wrong_model_no_capability_and_unbound_are_unknown(){
        for (model,cap,epoch) in [(None,true,42),(Some("A3048"),true,42),(Some("A3047"),false,42),(Some("A3047"),true,0)]{
            let v=Conversation::project(model,cap,Some(1),false).output(epoch);
            assert_eq!(v,(epoch,"unknown".into(),"unknown".into(),"unknown".into()));
        }
    }
}
