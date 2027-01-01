#[cfg(all(feature = "lab-bound-hd", any(feature = "lab-listening-modes", feature = "lab-wear-projection",
    feature = "lab-battery-projection", feature = "lab-conversation-awareness")))]
compile_error!("The read-only feature provider and HD action provider must be separate builds.");
#[cfg(all(feature = "lab-ca-write", feature = "lab-listening-write", not(feature = "lab-combined-control")))]
compile_error!("Two private writers require the shared lab-combined-control gate.");
#[cfg(feature = "lab-combined-control")]
#[path = "lab_combined_gate.rs"]
pub(crate) mod lab_combined_gate;
use anyhow::Result;
use tokio::{
    sync::{mpsc, oneshot, watch},
    time::{Duration, timeout},
};
use zbus::{connection::Builder, fdo};

#[cfg(feature = "lab-binding-readonly")]
#[path = "lab_binding.rs"]
pub(crate) mod lab_binding;
#[cfg(feature = "lab-binding-readonly")]
#[cfg_attr(feature = "lab-feature-readback", path = "lab_binding_ipc_readback.rs")]
#[cfg_attr(not(feature = "lab-feature-readback"), path = "lab_binding_ipc.rs")]
pub(crate) mod lab_binding_ipc;
#[cfg(feature = "lab-listening-write")]
#[path = "lab_listening_action.rs"]
pub(crate) mod lab_listening_action;
#[cfg(feature = "lab-listening-write")]
#[path = "lab_listening_write_ipc.rs"]
pub(crate) mod lab_listening_write_ipc;
#[cfg(feature = "lab-wear-projection")]
#[path = "wear_projection.rs"]
pub(crate) mod wear_projection;
#[cfg(feature = "lab-battery-projection")]
#[path = "battery_projection.rs"]
pub(crate) mod battery_projection;

#[cfg(feature = "lab-listening-modes")]
#[path = "lab_listening.rs"]
pub(crate) mod lab_listening;
#[cfg(feature = "lab-conversation-awareness")]
#[path = "lab_conversation.rs"]
pub(crate) mod lab_conversation;
#[cfg(feature = "lab-ca-write")]
#[path = "lab_ca_gate.rs"]
pub(crate) mod lab_ca_gate;
#[cfg(feature = "lab-ca-write")]
#[path = "lab_ca_ipc.rs"]
pub(crate) mod lab_ca_ipc;

const NAME: &str = "io.github.Lucenx9.PlasmaPods";
#[derive(Default, PartialEq)]
pub struct Published {
    pub json: String,
    pub current: Option<String>,
    #[cfg(feature = "lab-binding-readonly")]
    pub(crate) lab_binding: Option<lab_binding::Selection>,
    #[cfg(feature = "lab-wear-projection")]
    pub(crate) lab_wear: Option<wear_projection::Wear>,
    #[cfg(feature = "lab-battery-projection")]
    pub(crate) lab_battery: battery_projection::Battery,
    #[cfg(feature = "lab-listening-modes")]
    pub(crate) lab_listening: lab_listening::Listening,
    #[cfg(feature = "lab-listening-write")]
    pub(crate) lab_listening_report: lab_listening_action::Report,
    #[cfg(feature = "lab-conversation-awareness")]
    pub(crate) lab_conversation: lab_conversation::Conversation,
    #[cfg(feature = "lab-ca-write")]
    pub(crate) lab_ca_report: lab_ca_gate::Report,
    pub serials: [Option<String>; 3],
}

pub struct Request {
    pub target: Option<String>,
    pub text: Option<String>,
    pub key: String,
    pub value: u8,
    pub reply: oneshot::Sender<Result<u64>>,
    #[cfg(feature = "lab-bound-hd")]
    pub(crate) trial_hd: Option<lab_binding_ipc::TrialRequest>,
    #[cfg(feature = "lab-listening-write")]
    pub(crate) trial_listening: Option<lab_listening_write_ipc::ListeningRequest>,
}
struct Interface {
    state: watch::Receiver<Published>,
    actions: mpsc::Sender<Request>,
}

#[zbus::interface(name = "io.github.Lucenx9.PlasmaPods")]
impl Interface {
    // Plasma 6.3 has asyncCall but no DBus.Properties. Wait returns immediately
    // on a change and renews before Qt's default 25-second D-Bus deadline.
    async fn wait(&self, previous: &str) -> String {
        let mut state = self.state.clone();
        let same = state.borrow_and_update().json.as_str() == previous;
        if same {
            let _ = timeout(Duration::from_secs(18), state.changed()).await;
        }
        state.borrow().json.clone()
    }

    fn serial_numbers(&self) -> String {
        if option_env!("PLASMAPODS_PRIVATE_TRIAL_BUILD").is_some(){return "[]".into();}
        serde_json::to_string(&self.state.borrow().serials).unwrap_or_default()
    }

    async fn set(&self, key: &str, value: &str) -> fdo::Result<String> {
        let current = self.state.borrow().current.clone();
        self.send(current, key, value).await
    }

    async fn set_for(&self, pair: &str, key: &str, value: &str) -> fdo::Result<String> {
        self.send(Some(pair.into()), key, value).await
    }
}

impl Interface {
    async fn send(&self, target: Option<String>, key: &str, value: &str) -> fdo::Result<String> {
        // No legacy Set/SetFor bypass in a private trial build, with or
        // without the optional exact-binding action feature.
        if option_env!("PLASMAPODS_PRIVATE_TRIAL_BUILD").is_some() {
            return Err(fdo::Error::AccessDenied("Generic actions disabled in the private trial".into()));
        }
        let text = matches!(
            key,
            "rename" | "select" | "forget" | "forgetPair" | "retryKeys" | "profileRule" | "demoApp"
        )
        .then(|| value.trim().to_owned());
        let value = if text.is_some() {
            0
        } else {
            value
                .parse()
                .map_err(|_| fdo::Error::InvalidArgs("Invalid value".into()))?
        };
        let (reply, rx) = oneshot::channel();
        self.actions
            .try_send(Request {
                target,
                text,
                key: key.into(),
                value,
                reply,
                #[cfg(feature = "lab-bound-hd")]
                trial_hd: None,
                #[cfg(feature = "lab-listening-write")]
                trial_listening: None,
            })
            .map_err(|_| fdo::Error::Failed("Service busy".into()))?;
        let result = timeout(Duration::from_secs(12), rx)
            .await
            .map_err(|_| fdo::Error::TimedOut("No response".into()))?;
        let revision = result
            .map_err(|_| fdo::Error::Failed("Session ended".into()))?
            .map_err(|e| fdo::Error::Failed(e.to_string()))?;
        Ok(revision.to_string())
    }
}
#[cfg(feature = "lab-combined-control")]
fn combined_controls_enabled()->bool{
    lab_binding::trial_build() &&
    std::env::var("PLASMAPODS_LAB_SUPERVISED_SCOPE").as_deref()==Ok("1") &&
    std::env::var("PLASMAPODS_LAB_COMBINED_CONTROL").as_deref()==Ok("1") &&
    !["PLASMAPODS_LAB_CA_PER_ACTION","PLASMAPODS_LAB_CA_WRITE","PLASMAPODS_LAB_CA_SETTING",
      "PLASMAPODS_LAB_CA_CONSENT","PLASMAPODS_LAB_LISTENING_WRITE","PLASMAPODS_LAB_LISTENING_MODE",
      "PLASMAPODS_LAB_LISTENING_CONSENT","PLASMAPODS_LAB_HD_CONSENT","PLASMAPODS_EXPERIMENTAL_FDK_LAB",
      "PLASMAPODS_LAB_READBACK_EVENTS"].iter().any(|v|std::env::var_os(v).is_some())
}
pub async fn serve(
    state: watch::Receiver<Published>,
    actions: mpsc::Sender<Request>,
    demo: bool,
    #[cfg(feature = "lab-ca-write")] ca_actions:mpsc::Sender<lab_ca_ipc::Request>,
) -> Result<zbus::Connection> {
    #[cfg(feature = "lab-binding-readonly")]
    let lab = if demo || !lab_binding::trial_build() { None } else {
        std::env::var("PLASMAPODS_LAB_BINDING_CALLER").ok()
            .filter(|s| lab_binding::unique(s))
            .map(|caller|lab_binding_ipc::LabBinding {
              state:state.clone(), caller,
              #[cfg(feature = "lab-bound-hd")]
              actions:actions.clone(),
              #[cfg(feature = "lab-bound-hd")]
              consent:lab_binding_ipc::Consent::from_operator(),
            })
    };
    #[cfg(all(feature = "lab-listening-write", not(feature = "lab-combined-control")))]
    let listening = lab.as_ref().and_then(|lab|lab_listening_write_ipc::Writer::from_operator(state.clone(),lab.caller.clone(),actions.clone()));
    #[cfg(all(feature = "lab-ca-write", not(feature = "lab-combined-control")))]
    let ca = lab.as_ref().and_then(|g|lab_ca_ipc::Writer::from_operator(g.state.clone(),g.caller.clone(),ca_actions));
    #[cfg(feature = "lab-combined-control")]
    let (listening,ca) = if combined_controls_enabled() {
        match lab.as_ref() {
            Some(g)=>{
                let gate=lab_combined_gate::Shared::default();
                (Some(lab_listening_write_ipc::Writer::from_combined(state.clone(),g.caller.clone(),actions.clone(),gate.handle())),
                 Some(lab_ca_ipc::Writer::from_combined(g.state.clone(),g.caller.clone(),ca_actions,gate.handle())))
            }
            None=>(None,None),
        }
    }else{(None,None)};
    let builder = Builder::session().serve_at("/PlasmaPods", Interface { state, actions });
    let builder = if option_env!("PLASMAPODS_PRIVATE_TRIAL_BUILD").is_some(){builder}
        else{builder.serve_at("/PlasmaPods", crate::updates::Updates::new(demo))};
    #[cfg(feature = "lab-ca-write")]
    let builder=match ca {
        Some(writer)=>builder.serve_at("/PlasmaPods/LabBinding",writer),
        None=>builder,
    };
    #[cfg(feature = "lab-binding-readonly")]
    let builder = match lab {
        Some(lab) => builder.serve_at("/PlasmaPods/LabBinding",lab),
        None => builder,
    };
    #[cfg(feature = "lab-listening-write")]
    let builder = match listening {
        Some(writer) => builder.serve_at("/PlasmaPods/LabBinding",writer),
        None => builder,
    };
    let conn = builder.build().await?;
    conn.request_name_with_flags(NAME, fdo::RequestNameFlags::DO_NOT_QUEUE)
        .await?;
    Ok(conn)
}
