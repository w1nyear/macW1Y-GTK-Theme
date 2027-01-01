use crate::preferences::Preset;
use anyhow::{Context, Result, ensure};
use plasmapods::Session;
use serde::{Deserialize, Serialize};

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Profile {
    #[serde(default, deserialize_with = "Preset::saved")]
    pub settings: Option<Preset>,
    pub app: Option<String>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Profiles([Profile; 4]);

fn slot(id: u8) -> Result<usize> {
    ensure!((1..=4).contains(&id), "Invalid value");
    Ok(usize::from(id - 1))
}

impl Profiles {
    pub fn clear_orphaned_rules(&mut self) {
        for profile in &mut self.0 {
            if profile.settings.is_none() {
                profile.app = None;
            }
        }
    }

    pub fn get(&self, id: u8) -> Result<Preset> {
        self.0[slot(id)?]
            .settings
            .context("Save this profile first")
    }

    pub fn save(&mut self, id: u8, session: &Session) -> Result<()> {
        self.0[slot(id)?].settings = Some(Preset::capture(session)?);
        Ok(())
    }

    pub fn remove(&mut self, id: u8) -> Result<()> {
        self.0[slot(id)?] = Profile::default();
        Ok(())
    }

    pub fn bind(&mut self, rule: &str) -> Result<()> {
        let (id, app) = rule.split_once(':').context("Invalid value")?;
        let id = id.parse().ok().context("Invalid value")?;
        self.get(id)?;
        let app = if app.trim().is_empty() {
            ""
        } else {
            plasmapods::audio::application_id(app).context("Invalid application ID")?
        };
        let index = slot(id)?;
        ensure!(
            !self
                .0
                .iter()
                .enumerate()
                .any(|(i, p)| i != index && p.app.as_deref() == Some(app)),
            "Application already assigned"
        );
        self.0[index].app = (!app.is_empty()).then(|| app.to_owned());
        Ok(())
    }

    pub fn automated(&self) -> bool {
        self.0.iter().any(|p| p.app.is_some())
    }

    pub fn for_app(&self, app: &str) -> Option<Preset> {
        self.0
            .iter()
            .find(|p| p.app.as_deref() == Some(app))?
            .settings
    }
}

// Observe changes outside the AACP loop. Never reassert a rule on every volume update.
pub fn applications(
    bus: &zbus::Connection,
    address: bluer::Address,
) -> impl futures_util::Stream<Item = Option<String>> {
    use futures_util::StreamExt;
    futures_util::stream::unfold(address, move |address| async move {
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        Some((plasmapods::audio::active_app(bus, address).await, address))
    })
    .filter_map(|result| std::future::ready(result.ok()))
}

#[derive(Default)]
pub struct Trigger {
    last: Option<String>,
    manual: bool,
}

impl Trigger {
    pub fn newly_assigned(&self, before: &Profiles, after: &Profiles) -> bool {
        self.last
            .as_deref()
            .is_some_and(|app| before.for_app(app).is_none() && after.for_app(app).is_some())
    }

    pub fn manual(&mut self) {
        // An identified app already stays suppressed until a different one plays.
        self.manual = self.last.is_none();
    }

    pub fn change(&mut self, current: Option<String>) -> Option<&str> {
        let app = current?;
        let manual = std::mem::take(&mut self.manual);
        if self.last.as_ref() == Some(&app) {
            return None;
        }
        self.last = Some(app);
        self.last.as_deref().filter(|_| !manual)
    }
}

#[test]
fn manual_change_wins_over_first_poll_and_pause() {
    let mut trigger = Trigger::default();
    trigger.manual();
    assert_eq!(trigger.change(Some("music".into())), None);
    assert_eq!(trigger.change(None), None);
    assert_eq!(trigger.change(Some("music".into())), None);
    assert_eq!(trigger.change(Some("game".into())), Some("game"));
    assert_eq!(trigger.change(Some("music".into())), Some("music"));
}

#[cfg(test)]
#[path = "../tests/common/profile_trigger.rs"]
mod trigger_tests;
