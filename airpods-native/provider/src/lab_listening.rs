// SPDX-License-Identifier: AGPL-3.0-only
//! Read-only projection of upstream high-level listening state. No commands.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Listening {
    pub(crate) allowed: Vec<&'static str>,
    pub(crate) current: Option<&'static str>,
}
const MODES: [(u8,&str);4] = [(1,"off"),(2,"anc"),(3,"transparency"),(4,"adaptive")];
#[cfg(feature = "lab-listening-write")]
pub(crate) fn mode_id(mode:&str)->Option<u8>{MODES.iter().find_map(|(id,name)|(*name==mode).then_some(*id))}
impl Listening {
    pub(crate) fn from_reducer(allowed:&[u8], reported:Option<u8>, pending:bool)->Self{
        let allowed:Vec<_>=MODES.iter().filter_map(|(id,label)|allowed.contains(id).then_some(*label)).collect();
        let current=if pending||allowed.is_empty(){None}else{
            MODES.iter().find_map(|(id,label)|(Some(*id)==reported).then_some(*label))
        };
        Self{allowed,current}
    }
    pub(crate) fn output(&self,epoch:u64)->(u64,Vec<String>,String){
        (epoch,self.allowed.iter().map(|s|(*s).into()).collect(),self.current.unwrap_or("unknown").into())
    }
}

#[test]
fn reported_mode_and_selectability_are_independent(){
    let a=Listening::from_reducer(&[3,4,3,2,99],Some(1),false);
    assert_eq!(a.allowed,vec!["anc","transparency","adaptive"]);
    assert_eq!(a.current,Some("off"));
    assert_eq!(a.output(8).0,8);
}
#[test]
fn absent_pending_or_untrusted_mode_never_becomes_default(){
    for (m,p) in [(None,false),(Some(4),true),(Some(99),false)]{
        assert_eq!(Listening::from_reducer(&[1,2,3,4],m,p).current,None);
    }
    assert_eq!(Listening::from_reducer(&[250],Some(4),false).output(6),(6,vec![],"unknown".into()));
    assert!(Listening::from_reducer(&[2,3,4],Some(3),false).allowed.iter().all(|m|*m!="off"&&*m!="spatial"));
}
