use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

fn config() -> Result<std::path::PathBuf> {
    let root = std::env::var_os("XDG_CONFIG_HOME")
        .map(std::path::PathBuf::from)
        .filter(|root| root.is_absolute())
        .or_else(|| std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join(".config")));
    Ok(root
        .context("Settings unavailable")?
        .join("plasmapods/preferences.json"))
}

#[derive(Clone, Copy, Serialize, Deserialize)]
pub struct DevicePrefs {
    pub pause: bool,
    pub popup: bool,
    #[serde(default)]
    pub alerts: bool,
    #[serde(default)]
    pub osd: bool,
    #[serde(default)]
    pub proximity: bool,
    #[serde(default)]
    pub auto_connect: bool,
    #[serde(default)]
    pub lid_popup: bool,
    #[serde(default)]
    pub pause_last: bool,
    #[serde(default)]
    pub duck_mode: u8,
    #[serde(default)]
    pub duck_resume: bool,
    #[serde(default)]
    pub history: bool,
    #[serde(default)]
    pub export_battery: bool,
    #[serde(default)]
    pub resume: bool,
    #[serde(default)]
    pub duck: u8,
    #[serde(default, deserialize_with = "Preset::saved")]
    pub preset: Option<Preset>,
    #[serde(default)]
    pub remembered_hd: Option<crate::microphone::Mode>,
    #[serde(default)]
    pub microphone_side: Option<u8>,
}

/// Only the listening settings explicitly confirmed by a device are saved.
#[derive(Clone, Copy, Serialize)]
pub struct Preset {
    pub mode: u8,
    level: Option<u8>,
    personal: Option<u8>,
    conversation: Option<u8>,
}

impl Preset {
    // Pins and profiles require a valid mode. All other settings are optional.
    pub(crate) fn saved<'de, D: serde::Deserializer<'de>>(
        input: D,
    ) -> Result<Option<Self>, D::Error> {
        let raw = Option::<RawControls>::deserialize(input)?;
        let mut settings = validated_controls(raw.unwrap_or_default());
        Ok(settings.remove("mode").map(|mode| Self {
            mode,
            level: settings.remove("level"),
            personal: settings.remove("personal"),
            conversation: settings.remove("conversation"),
        }))
    }

    fn entries(self) -> [(&'static str, Option<u8>); 4] {
        [
            ("personal", self.personal),
            ("conversation", self.conversation),
            ("level", self.level),
            ("mode", Some(self.mode)),
        ]
    }

    pub fn covers(self, key: &str) -> bool {
        self.entries()
            .iter()
            .any(|(name, value)| *name == key && value.is_some())
    }

    pub fn capture(session: &plasmapods::Session) -> Result<Self> {
        let device = &session.device;
        let confirmed = |key| {
            if !device.supports(key) || device.pending_edits.control(key).is_some() {
                return None;
            }
            device.settings.get(key).copied()
        };
        session.ensure_mode_idle()?;
        Ok(Self {
            mode: confirmed("mode").context("Listening mode unavailable")?,
            level: confirmed("level"),
            personal: confirmed("personal"),
            conversation: confirmed("conversation"),
        })
    }

    // App rules leave manual edits alone for both writes and matching Readings.
    pub fn without_pending(self, edits: &plasmapods::PendingEdits) -> Self {
        Self {
            mode: self.mode,
            personal: self
                .personal
                .filter(|_| edits.control("personal").is_none()),
            conversation: self
                .conversation
                .filter(|_| edits.control("conversation").is_none()),
            level: self.level.filter(|_| edits.control("level").is_none()),
        }
    }

    pub fn profile_changes(self, device: &plasmapods::Device) -> Vec<(&'static str, u8)> {
        self.changes(device, false)
    }

    pub fn reconnect_changes(self, device: &plasmapods::Device) -> Vec<(&'static str, u8)> {
        self.changes(device, true)
    }

    fn changes(self, device: &plasmapods::Device, reconnect: bool) -> Vec<(&'static str, u8)> {
        self.entries()
            .into_iter()
            .filter_map(|(key, desired)| {
                let value = desired?;
                let reading = device.settings.get(key).copied();
                let edit = device.pending_edits.control(key);
                let needed = if key == "mode" {
                    // A matching mode supersedes an expired choice without a write.
                    reading? != value || device.pending_edits.is_unconfirmed(key)
                } else if reconnect {
                    // Only a pinned snapshot may fill gaps, and pending choices win.
                    edit.is_none() && reading != Some(value)
                } else {
                    // An opposite write can still land after a matching Reading.
                    reading? != value || edit.is_some_and(|choice| choice != value)
                };
                (needed && device.command(key, value).is_some()).then_some((key, value))
            })
            .collect()
    }
}

impl Default for DevicePrefs {
    fn default() -> Self {
        Self {
            pause: true,
            popup: true,
            alerts: false,
            osd: false,
            proximity: false,
            auto_connect: false,
            lid_popup: false,
            pause_last: false,
            duck_mode: 0,
            duck_resume: false,
            history: false,
            export_battery: false,
            resume: true,
            duck: 0,
            preset: None,
            remembered_hd: None,
            microphone_side: None,
        }
    }
}

pub type Controls = BTreeMap<String, u8>;
type RawControls = BTreeMap<String, serde_json::Value>;

fn validated_controls(raw: RawControls) -> Controls {
    let mut settings = raw
        .into_iter()
        .filter_map(|(key, value)| Some((key, u8::try_from(value.as_u64()?).ok()?)))
        .collect();
    plasmapods::Device::validate_settings(&mut settings);
    settings
}

fn saved_controls<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> Result<BTreeMap<String, Controls>, D::Error> {
    let pairs = BTreeMap::<String, RawControls>::deserialize(input)?;
    Ok(pairs
        .into_iter()
        .map(|(id, mut raw)| {
            raw.remove("microphone");
            (id, validated_controls(raw))
        })
        .collect())
}

#[derive(Default, Clone, Serialize, Deserialize)]
pub struct Preferences {
    #[serde(skip)]
    load_failed: bool,
    #[serde(skip)]
    pending_hd_opt_outs: BTreeSet<String>,
    #[serde(flatten)]
    pub defaults: DevicePrefs,
    #[serde(default)]
    pub language: u8,
    #[serde(default)]
    pub indicator: bool,
    #[serde(default)]
    devices: BTreeMap<String, DevicePrefs>,
    #[serde(default, deserialize_with = "saved_controls")]
    controls: BTreeMap<String, Controls>,
    #[serde(default)]
    pub profiles: BTreeMap<String, crate::profiles::Profiles>,
}

impl Preferences {
    fn parse(data: &[u8]) -> Result<Self> {
        // Early versions stored just [pause, popup].
        if let Ok([pause, popup]) = serde_json::from_slice::<[bool; 2]>(data) {
            return Ok(Self {
                defaults: DevicePrefs {
                    pause,
                    popup,
                    resume: false,
                    ..Default::default()
                },
                ..Default::default()
            });
        }
        let mut prefs: Self = serde_json::from_slice(data)?;
        // Legacy defaults apply to every pair. Sharing, proximity and writes require a device opt-in.
        prefs.defaults.proximity = false;
        for device in prefs.devices.values_mut().chain([&mut prefs.defaults]) {
            device.validate_conversation();
            device.validate_proximity();
        }
        prefs.defaults.history = false;
        prefs.defaults.duck_mode = 0;
        prefs.defaults.duck_resume = false;
        prefs.defaults.export_battery = false;
        prefs.defaults.preset = None;
        prefs.defaults.remembered_hd = None;
        prefs.defaults.microphone_side = None;
        for profiles in prefs.profiles.values_mut() {
            profiles.clear_orphaned_rules();
        }
        if prefs.language > 2 {
            prefs.language = 0
        }
        Ok(prefs)
    }

    pub fn without_pair(&self, key: &str, demo: bool) -> Result<Self> {
        // The startup fallback for unreadable settings contains no other pairs.
        let mut next = if demo { self.clone() } else { Self::read()? };
        // Forget reloads the file. An HD opt-out takes effect even if its save failed.
        for id in &self.pending_hd_opt_outs {
            if let Some(device) = next.devices.get_mut(id) {
                device.remembered_hd = None;
            }
        }
        next.devices.remove(key);
        next.controls.remove(key);
        next.profiles.remove(key);
        Ok(next)
    }

    pub fn disable_history(&mut self) {
        for prefs in self.devices.values_mut() {
            prefs.history = false;
        }
    }

    fn read() -> Result<Self> {
        match std::fs::read(config()?) {
            Ok(data) => Self::parse(&data),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(error) => Err(error.into()),
        }
    }

    pub fn load() -> Self {
        if crate::session::PRIVATE_TRIAL {
            return Self {
                defaults: DevicePrefs {
                    pause: false, popup: false, resume: false, alerts: false, osd: false,
                    proximity: false, auto_connect: false, lid_popup: false,
                    pause_last: false, duck_mode: 0, duck_resume: false,
                    history: false, export_battery: false, duck: 0,
                    preset: None, remembered_hd: None, microphone_side: None,
                },
                ..Self::default()
            };
        }
        // Unreadable settings may contain an opt-out. Only a missing file is a fresh setup.
        Self::read().unwrap_or_else(|_| Self {
            load_failed: true,
            defaults: DevicePrefs {
                pause: false,
                resume: false,
                ..DevicePrefs::default()
            },
            ..Self::default()
        })
    }
    pub fn get(&self, device: Option<&str>) -> DevicePrefs {
        let mut effective = device
            .and_then(|id| self.devices.get(id))
            .copied()
            .unwrap_or(self.defaults);
        // Keep the stored resume choice while automatic pausing is off.
        effective.resume &= effective.pause;
        effective
    }
    pub fn controls(&self, device: Option<&str>) -> Controls {
        let mut choices = device
            .and_then(|id| self.controls.get(id))
            .cloned()
            .unwrap_or_default();
        if let Some(snapshot) = self.get(device).preset {
            choices.retain(|key, _| !snapshot.covers(key));
        }
        choices
    }

    pub fn remember_control(&mut self, device: String, key: &str, value: u8) {
        self.controls
            .entry(device)
            .or_default()
            .insert(key.to_owned(), value);
    }

    pub fn update(&mut self, device: Option<String>, key: &str, v: u8) -> Result<()> {
        match key {
            "language" if v <= 2 => self.language = v,
            "indicator" if v <= 1 => self.indicator = v == 1,
            "language" | "indicator" => anyhow::bail!("Invalid value"),
            _ => {
                let id = device.context("Device unavailable")?;
                let prefs = self.devices.entry(id).or_insert(self.defaults);
                prefs.update(key, v)?;
            }
        }
        Ok(())
    }
    pub fn set_microphone_side(&mut self, device: String, side: u8) {
        self.devices
            .entry(device)
            .or_insert(self.defaults)
            .microphone_side = Some(side);
    }
    pub fn remember_hd(&mut self, device: String, mode: Option<crate::microphone::Mode>) {
        if mode.is_none() {
            self.pending_hd_opt_outs.insert(device.clone());
        }
        self.devices
            .entry(device)
            .or_insert(self.defaults)
            .remembered_hd = mode;
    }
    pub fn set_preset(&mut self, device: String, preset: Option<Preset>) {
        self.devices.entry(device).or_insert(self.defaults).preset = preset;
    }
    pub fn ensure_loaded(&self) -> Result<()> {
        ensure!(!self.load_failed, "Cannot save fallback preferences");
        Ok(())
    }

    pub fn save(&mut self) -> Result<()> {
        ensure!(!crate::session::PRIVATE_TRIAL, "No preference writes in the supervised trial");
        use std::io::Write;
        self.ensure_loaded()?;
        let path = config()?;
        let directory = path.parent().context("Invalid path")?;
        std::fs::create_dir_all(directory)?;
        let mut file = tempfile::NamedTempFile::new_in(directory)?;
        file.write_all(&serde_json::to_vec(self)?)?;
        file.as_file().sync_all()?;
        file.persist(path)?;
        self.pending_hd_opt_outs.clear();
        Ok(())
    }
}

impl DevicePrefs {
    fn validate_proximity(&mut self) {
        self.auto_connect &= self.proximity;
        self.lid_popup &= self.proximity;
    }

    fn validate_conversation(&mut self) {
        // An unknown mode authorizes neither a pause nor a volume change.
        if self.duck_mode > 2 {
            self.duck_mode = 0;
            self.duck = 0;
        }
        if self.duck >= 100 {
            self.duck = 0;
        }
        self.duck_resume &= self.duck_mode == 2;
    }

    fn update(&mut self, key: &str, v: u8) -> Result<()> {
        if key == "duckMode" {
            ensure!(v < 3, "Invalid value");
            self.duck_mode = v;
            self.duck_resume &= v == 2;
            return Ok(());
        }
        if key == "duck" {
            ensure!(v < 100, "Invalid value");
            self.duck = v;
            return Ok(());
        }
        ensure!(v <= 1, "Invalid value");
        let enabled = v == 1;
        match key {
            "pause" => self.pause = enabled,
            "resume" if self.pause => self.resume = enabled,
            "proximity" => {
                self.proximity = enabled;
                self.validate_proximity();
            }
            "autoConnect" if self.proximity => self.auto_connect = enabled,
            "lidPopup" if self.proximity => self.lid_popup = enabled,
            "history" => self.history = enabled,
            "pauseLast" => self.pause_last = enabled,
            "duckResume" if self.duck_mode == 2 => self.duck_resume = enabled,
            _ => self.notification(key, enabled)?,
        }
        Ok(())
    }

    fn notification(&mut self, key: &str, enabled: bool) -> Result<()> {
        match key {
            "exportBattery" => self.export_battery = enabled,
            "osd" => self.osd = enabled,
            "alerts" => self.alerts = enabled,
            "popup" => self.popup = enabled,
            _ => anyhow::bail!("Invalid value"),
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_pairs_never_inherit_proximity_sharing_or_automatic_writes() {
        let data = br#"{"pause":true,"popup":false,"proximity":true,"auto_connect":true,
            "export_battery":true,"preset":{"mode":3}}"#;
        let prefs = Preferences::parse(data).unwrap();
        let other = prefs.get(Some("other"));
        assert!(!other.proximity && !other.auto_connect && !other.export_battery);
        assert!(other.preset.is_none());
        assert!(other.pause && !other.popup);
    }

    #[test]
    fn invalid_pinned_values_do_not_hide_saved_choices() {
        for (level, mode) in [(101, 9), (-1, 256)] {
            let data = serde_json::json!({
                "pause": true, "popup": false,
                "devices": {
                    "buds": {"pause": true, "popup": false,
                        "preset": {"mode": 4, "level": level, "personal": 1, "future": true}},
                    "other": {"pause": true, "popup": false, "preset": {"mode": mode}}
                },
                "controls": {"buds": {"level": 0, "personal": 0}, "other": {"mode": 3}}
            });
            let prefs = Preferences::parse(&serde_json::to_vec(&data).unwrap()).unwrap();
            assert_eq!(
                prefs.controls(Some("buds")),
                Controls::from([("level".into(), 0)])
            );
            assert!(prefs.get(Some("other")).preset.is_none());
            assert_eq!(prefs.controls(Some("other"))["mode"], 3);
        }
    }

    #[test]
    fn invalid_listening_profiles_release_their_apps() {
        let data = br#"{"pause":true,"popup":false,"profiles":{"buds":[
            {"settings":{"mode":-1},"app":"music"},
            {"settings":{"mode":9},"app":"work"},
            {"settings":null,"app":"game"},
            {"settings":{"mode":4,"level":0,"personal":3}}
        ]}}"#;
        let mut prefs = Preferences::parse(data).unwrap();
        let profiles = prefs.profiles.get_mut("buds").unwrap();
        assert!(!profiles.automated());
        for id in 1..=3 {
            assert!(profiles.get(id).is_err());
        }
        for app in ["music", "work", "game"] {
            profiles.bind(&format!("4:{app}")).unwrap();
            let saved = profiles.for_app(app).unwrap();
            assert_eq!(saved.level, Some(0));
            assert_eq!(saved.personal, None);
        }
    }

    #[test]
    fn enabling_proximity_does_not_restore_stale_opt_ins() {
        let data = br#"{"pause":true,"popup":false,"devices":{
            "off":{"pause":true,"popup":false,"proximity":false,"auto_connect":true,"lid_popup":true},
            "on":{"pause":true,"popup":false,"proximity":true,"auto_connect":true,"lid_popup":true}
        }}"#;
        let mut prefs = Preferences::parse(data).unwrap();
        prefs.update(Some("off".into()), "proximity", 1).unwrap();
        let enabled = prefs.get(Some("off"));
        assert!(enabled.proximity && !enabled.auto_connect && !enabled.lid_popup);
        let other = prefs.get(Some("on"));
        assert!(other.proximity && other.auto_connect && other.lid_popup);
    }

    #[test]
    fn invalid_manual_controls_do_not_block_other_choices() -> Result<()> {
        let prefs = Preferences::parse(
            br#"{"pause":true,"popup":false,"language":2,
            "controls":{"buds":{"level":-1,"chime":256,"microphone":1,"personal":0},
                        "other":{"mode":3,"stem":"1"}}
        }"#,
        )?;
        assert_eq!(
            prefs.controls(Some("buds")),
            Controls::from([("personal".into(), 0)])
        );
        assert_eq!(
            prefs.controls(Some("other")),
            Controls::from([("mode".into(), 3)])
        );
        assert_eq!(prefs.language, 2);
        Ok(())
    }

    #[test]
    fn reloading_swipe_intervals_validates_widget_choices() {
        for value in 0..=4 {
            let mut prefs = Preferences::default();
            prefs.remember_control("pair".into(), "swipeInterval", value);
            let saved = Preferences::parse(&serde_json::to_vec(&prefs).unwrap()).unwrap();
            let controls = saved.controls(Some("pair"));
            assert_eq!(
                controls.get("swipeInterval").copied(),
                (1..=3).contains(&value).then_some(value)
            );
        }
    }

    #[test]
    fn wear_opt_outs_survive_reload_for_each_pair() {
        let mut prefs = Preferences::default();
        prefs.update(Some("first".into()), "resume", 0).unwrap();
        prefs.update(Some("second".into()), "pause", 0).unwrap();
        let saved = Preferences::parse(&serde_json::to_vec(&prefs).unwrap()).unwrap();
        let first = saved.get(Some("first"));
        let second = saved.get(Some("second"));
        let other = saved.get(Some("other"));
        assert!(first.pause && !first.resume);
        assert!(!second.pause && !second.resume);
        assert!(other.pause && other.resume);
    }

    #[test]
    fn legacy_defaults_survive_per_device_updates_and_reload() {
        for data in [
            r#"[true,false]"#,
            r#"{"pause":true,"popup":false,"language":2,"duck":25}"#,
        ] {
            let mut prefs = Preferences::parse(data.as_bytes()).unwrap();
            let language = prefs.language;
            let duck = prefs.defaults.duck;
            prefs.update(Some("first".into()), "pause", 0).unwrap();
            prefs.update(None, "indicator", 1).unwrap();
            let saved = Preferences::parse(&serde_json::to_vec(&prefs).unwrap()).unwrap();
            assert!(!saved.get(Some("first")).pause);
            let second = saved.get(Some("second"));
            assert!(second.pause && !second.resume && !second.popup);
            assert_eq!(second.duck, duck);
            assert_eq!(saved.language, language);
            assert!(saved.indicator);
        }
    }

    #[test]
    fn invalid_global_values_are_independent_of_device_selection() {
        for (key, value) in [("language", 3), ("indicator", 2)] {
            let error = Preferences::default().update(None, key, value).unwrap_err();
            assert_eq!(error.to_string(), "Invalid value");
        }
    }

    #[test]
    fn only_pinned_confirmed_values_fill_gaps_on_reconnect() {
        let mut session = plasmapods::Session::new("ready", false);
        session.device.model = plasmapods::Model::lookup("A3048");
        session
            .device
            .settings
            .extend([("mode", 3), ("level", 0), ("personal", 1)]);
        session.device.mark_sent("personal", 0);
        let pinned = Preset::capture(&session).unwrap();
        let device = &mut session.device;
        device.settings.clear();
        device.pending_edits = Default::default();
        device.settings.insert("mode", 3);
        assert!(pinned.profile_changes(device).is_empty());
        assert_eq!(pinned.reconnect_changes(device), [("level", 0)]);
        device.mark_sent("level", 0);
        assert!(pinned.reconnect_changes(device).is_empty());
        device.pending_edits = Default::default();
        device.model = plasmapods::Model::lookup("A2084");
        assert!(pinned.reconnect_changes(device).is_empty());
    }

    fn listening_session() -> plasmapods::Session {
        let mut session = plasmapods::Session::new("ready", false);
        session.device.model = plasmapods::Model::lookup("A3048");
        session
            .report(&[4, 0, 4, 0, 9, 0, 0x0d, 3, 0, 0, 0])
            .unwrap();
        session
    }

    const ON: [u8; 11] = [4, 0, 4, 0, 9, 0, 0x28, 1, 0, 0, 0];
    const OFF: [u8; 11] = [4, 0, 4, 0, 9, 0, 0x28, 2, 0, 0, 0];
    const SPEECH: [u8; 10] = [4, 0, 4, 0, 0x4b, 0, 1, 1, 0, 1];

    #[test]
    fn late_on_after_expiry_cannot_resume_speech_or_enter_a_preset() {
        let mut session = listening_session();
        session.sent("conversation", 1);
        session.sent("conversation", 0);
        session.expire_edits(session.edit_deadline().unwrap());
        session.report(&ON).unwrap();
        assert_eq!(session.device.conversation(&SPEECH, 25), None);
        assert_eq!(Preset::capture(&session).unwrap().conversation, None);
        let snapshot = serde_json::to_value(&session).unwrap();
        assert_eq!(snapshot["device"]["sent"]["conversation"], 0);
        assert_eq!(
            snapshot["device"]["pendingEdits"]["conversation"]["state"],
            "unconfirmed"
        );
        session.report(&OFF).unwrap();
        assert_eq!(Preset::capture(&session).unwrap().conversation, Some(0));
    }

    #[test]
    fn earlier_off_blocks_speech_and_capture_until_on_is_confirmed() {
        let mut session = listening_session();
        session.sent("conversation", 0);
        session.sent("conversation", 1);
        assert_eq!(session.device.conversation(&SPEECH, 25), None);
        session.report(&OFF).unwrap();
        assert_eq!(session.device.conversation(&SPEECH, 25), None);
        assert_eq!(Preset::capture(&session).unwrap().conversation, None);
        session.report(&ON).unwrap();
        assert_eq!(session.device.conversation(&SPEECH, 25), Some(25));
        assert_eq!(Preset::capture(&session).unwrap().conversation, Some(1));
    }

    #[test]
    fn only_profile_apply_reverses_pending_zero_after_an_earlier_reading() {
        let mut session = listening_session();
        let reading = [4, 0, 4, 0, 9, 0, 0x2e, 49, 0, 0, 0];
        session.report(&reading).unwrap();
        let pinned = Preset::capture(&session).unwrap();
        session.sent("level", 49);
        session.sent("level", 0);
        session.report(&reading).unwrap();
        assert_eq!(Preset::capture(&session).unwrap().level, None);
        for level in [49, 80] {
            let preset = Preset {
                level: Some(level),
                ..pinned
            };
            assert!(preset.reconnect_changes(&session.device).is_empty());
            assert_eq!(preset.profile_changes(&session.device), [("level", level)]);
        }
        session
            .report(&[4, 0, 4, 0, 9, 0, 0x2e, 0, 0, 0, 0])
            .unwrap();
        assert_eq!(Preset::capture(&session).unwrap().level, Some(0));
    }

    #[test]
    fn preset_reverses_an_opposite_pending_command_only_on_apply() {
        let mut session = listening_session();
        session
            .device
            .settings
            .extend([("level", 49), ("personal", 1)]);
        let preset = Preset::capture(&session).unwrap();
        let device = &mut session.device;
        assert!(preset.profile_changes(device).is_empty());
        device.mark_sent("level", 0);
        device.mark_sent("personal", 0);
        for level in [49, 80] {
            let preset = Preset {
                level: Some(level),
                ..preset
            };
            assert_eq!(
                preset.profile_changes(device),
                [("personal", 1), ("level", level)]
            );
            assert!(preset.reconnect_changes(device).is_empty());
        }
    }
}
