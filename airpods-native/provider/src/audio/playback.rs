use super::{Sink, pactl, remote_player};
use anyhow::Result;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use tokio::time::{Duration, Instant};
use zbus::{Connection, OwnedVariant, Proxy, Variant, fdo::DBusProxy};
pub struct Player {
    pub pid: u32,
    pub desktop: String,
}

const MPRIS: &str = "/org/mpris/MediaPlayer2";

// Some native PipeWire streams publish labels but no process identity.
fn matches_without_process(props: &Value, app: &str) -> bool {
    if !props["application.process.id"].is_null() {
        return false;
    }
    if let Some(id) = props["application.id"].as_str().filter(|id| !id.is_empty()) {
        return id.trim_end_matches(".desktop") == app;
    }
    let Some(name) = props["application.name"].as_str() else {
        return false;
    };
    props["application.icon_name"] == app
        && props["node.name"] == name
        && name.eq_ignore_ascii_case(app.rsplit_once('.').map_or(app, |(_, label)| label))
}

impl Player {
    fn desktop_id(&self) -> &str {
        self.desktop.trim_end_matches(".desktop")
    }

    pub(super) fn matches(&self, props: &Value, unique: bool) -> bool {
        if remote_player(&self.desktop) || super::remote_stream(props) {
            return false;
        }
        let app = self.desktop_id();
        let fallback = unique && !app.is_empty();
        // A sandbox PID may refer to a different process on the host.
        if let Some(id) = props["pipewire.access.portal.app_id"]
            .as_str()
            .filter(|id| !id.is_empty())
        {
            return fallback && id.trim_end_matches(".desktop") == app;
        }
        self.matches_native(props, fallback, app)
    }

    fn matches_native(&self, props: &Value, fallback: bool, app: &str) -> bool {
        let pid = props["application.process.id"]
            .as_str()
            .and_then(|id| id.parse().ok());
        if pid == Some(self.pid) {
            return true;
        }
        let Some(binary) = props["application.process.binary"].as_str() else {
            return fallback && matches_without_process(props, app);
        };
        fallback && (app == binary || app == format!("{binary}_{binary}"))
    }

    async fn lookup(bus: &Connection, dbus: &DBusProxy<'_>, owner: &str) -> Result<Self> {
        let pid = dbus
            .get_connection_unix_process_id(owner.try_into()?)
            .await?;
        let root = Proxy::new(bus, owner, MPRIS, "org.mpris.MediaPlayer2").await?;
        let desktop = root
            .get_property::<String>("DesktopEntry")
            .await
            .unwrap_or_default();
        Ok(Self { pid, desktop })
    }
}

#[derive(Default)]
struct MediaOwner {
    remote: bool,
    chromium: bool,
}

async fn media_owners(proxy: &DBusProxy<'_>) -> Result<BTreeMap<String, MediaOwner>> {
    let names = proxy.list_names().await?;
    let mut owners = BTreeMap::new();
    for name in names
        .iter()
        .filter(|n| n.starts_with("org.mpris.MediaPlayer2."))
    {
        let owner = match proxy.get_name_owner(name.as_ref()).await {
            Ok(owner) => owner.to_string(),
            Err(zbus::fdo::Error::NameHasNoOwner(_)) => continue,
            Err(error) => return Err(error.into()),
        };
        let service = owners.entry(owner).or_insert_with(MediaOwner::default);
        service.remote |= remote_player(name.as_str());
        service.chromium |= name
            .strip_prefix("org.mpris.MediaPlayer2.chromium.instance")
            .is_some_and(|pid| pid.parse::<u32>().is_ok());
    }
    Ok(owners)
}

#[derive(Default)]
struct Players {
    local: BTreeMap<String, Player>,
    chromium: BTreeSet<String>,
}

async fn players(bus: &Connection) -> Result<Players> {
    let proxy = DBusProxy::new(bus).await?;
    let mut players = Players::default();
    for (owner, service) in media_owners(&proxy).await? {
        if service.remote {
            continue;
        }
        let player = match Player::lookup(bus, &proxy, &owner).await {
            Ok(player) => player,
            Err(_) if !proxy.name_has_owner(owner.as_str().try_into()?).await? => continue,
            Err(error) => return Err(error),
        };
        if service.chromium {
            players.chromium.insert(owner.clone());
        }
        players.local.insert(owner, player);
    }
    Ok(players)
}

pub async fn streams() -> Result<Vec<Value>> {
    Ok(serde_json::from_slice(
        &pactl(&["--format=json", "list", "sink-inputs"]).await?,
    )?)
}

async fn transport<'a>(bus: &'a Connection, owner: &'a str) -> zbus::Result<Proxy<'a>> {
    // Pause can return before PlaybackStatus changes. Poll the player, not a cached value.
    zbus::proxy::Builder::<Proxy<'_>>::new(bus)
        .destination(owner)
        .path(MPRIS)
        .interface("org.mpris.MediaPlayer2.Player")
        .cache_properties(zbus::proxy::CacheProperties::No)
        .build()
        .await
}

fn owner_of(players: &BTreeMap<String, Player>, stream: &Value) -> Option<String> {
    // A native process ID can identify one instance even when desktop entries coincide.
    for fallback in [false, true] {
        let mut matched = players
            .iter()
            .filter(|(_, player)| player.matches(&stream["properties"], fallback));
        if let Some((owner, _)) = matched.next() {
            return matched.next().is_none().then(|| owner.clone());
        }
    }
    None
}

fn routed_owner(
    players: &BTreeMap<String, Player>,
    streams: &[Value],
    stream: &Value,
) -> Option<String> {
    let owner = owner_of(players, stream)?;
    let player = &players[&owner];
    for other in streams {
        if other["corked"] != false || other["sink"] == stream["sink"] {
            continue;
        }
        if !player.matches(&other["properties"], true) {
            continue;
        }
        // Only distinct native PIDs can disambiguate a match across outputs.
        if !player.matches(&stream["properties"], false) || owner_of(players, other)? == owner {
            return None;
        }
    }
    Some(owner)
}

fn single_stream<'a>(sink: &Sink, streams: &'a [Value]) -> Option<(&'a Value, u64)> {
    let inputs = sink.active_inputs(streams)?;
    let [stream] = inputs.as_slice() else {
        return None;
    };
    Some((stream, stream["index"].as_u64()?))
}

struct Playing {
    owner: String,
    stream: u64,
    properties: Proxy<'static>,
    changes: zbus::proxy::SignalStream<'static>,
}

impl Playing {
    async fn observe(bus: &Connection, sink: &Sink, streams: &[Value]) -> Result<Option<Self>> {
        let Some((input, stream)) = single_stream(sink, streams) else {
            return Ok(None);
        };
        let players = players(bus).await?;
        let Some(owner) = routed_owner(&players.local, streams, input) else {
            return Ok(None);
        };
        let properties = Proxy::new_owned(
            bus.clone(),
            owner.clone(),
            MPRIS,
            "org.freedesktop.DBus.Properties",
        )
        .await?;
        let changes = properties
            .receive_signal_with_args("PropertiesChanged", &[(0, "org.mpris.MediaPlayer2.Player")])
            .await?;
        let proxy = transport(bus, &owner).await?;
        let status = proxy.get_property::<String>("PlaybackStatus").await?;
        Ok((status == "Playing").then_some(Self {
            owner,
            stream,
            properties,
            changes,
        }))
    }

    fn matching_stream<'a>(
        &self,
        sink: &Sink,
        players: &Players,
        inputs: &'a [Value],
    ) -> Option<&'a Value> {
        let (input, index) = single_stream(sink, inputs)?;
        if index != self.stream || routed_owner(&players.local, inputs, input)? != self.owner {
            return None;
        }
        Some(input)
    }
}

// MPRIS can take long enough for the player to move to another output.
// Recheck the selected pair and its streams after the last status reply.
async fn current_route(
    bus: &Connection,
    address: bluer::Address,
    sink: &Sink,
) -> Result<(Players, Vec<Value>)> {
    let players = players(bus).await?;
    let current = Sink::find(address).await?;
    if current.index != sink.index || current.name != sink.name {
        return Ok((players, Vec::new()));
    }
    Ok((players, streams().await?))
}

fn skip_candidates(
    sink: &Sink,
    streams: &[Value],
    players: &BTreeMap<String, Player>,
) -> BTreeSet<String> {
    sink.active_inputs(streams)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|stream| routed_owner(players, streams, stream))
        .collect()
}

// A notification may overlap a player. Stem presses need a unique player, whereas
// automatic pause and later resume also need a unique stream.
async fn skip_target(
    bus: &Connection,
    sink: &Sink,
    streams: &[Value],
    address: Option<bluer::Address>,
) -> Result<Option<String>> {
    let players = players(bus).await?;
    let mut target = None;
    let candidates = skip_candidates(sink, streams, &players.local);
    for owner in &candidates {
        let status: String = transport(bus, owner)
            .await?
            .get_property("PlaybackStatus")
            .await?;
        if status == "Playing" && target.replace(owner.clone()).is_some() {
            return Ok(None);
        }
    }
    let (Some(address), Some(owner)) = (address, &target) else {
        return Ok(target);
    };
    let (players, inputs) = current_route(bus, address, sink).await?;
    let current = skip_candidates(sink, &inputs, &players.local);
    // Newly routed players haven't had their playback status checked.
    if !current.contains(owner) || !current.is_subset(&candidates) {
        return Ok(None);
    }
    Ok(target)
}

/// Dispatch a stem press using the caller's routing snapshot.
pub async fn skip_routed(
    bus: &Connection,
    sink: &Sink,
    streams: &[Value],
    press: crate::Press,
) -> Result<()> {
    let target = skip_target(bus, sink, streams, None).await?;
    send_skip(bus, target, press).await
}

async fn send_skip(bus: &Connection, target: Option<String>, press: crate::Press) -> Result<()> {
    if let Some(owner) = target {
        let method = match press {
            crate::Press::Double => "Next",
            crate::Press::Triple => "Previous",
        };
        transport(bus, &owner)
            .await?
            .call_noreply(method, &())
            .await?;
    }
    Ok(())
}

// Next and Previous can change the track while the player stays Paused.
// Some players omit track IDs. Keep the existing stream checks for those players.
async fn track_id(player: &Proxy<'_>) -> Result<Option<OwnedVariant>> {
    let get = player.get_property::<BTreeMap<String, OwnedVariant>>("Metadata");
    let mut metadata = tokio::time::timeout(Duration::from_millis(500), get).await??;
    match metadata.remove("mpris:trackid") {
        None => Ok(None),
        Some(id) if matches!(*id, Variant::ObjectPath(_) | Variant::Str(_)) => Ok(Some(id)),
        Some(_) => anyhow::bail!("Invalid MPRIS track ID"),
    }
}

fn track_changed(
    track: Option<&Variant<'_>>,
    metadata: Option<&Variant<'_>>,
    invalidated: &[&str],
) -> bool {
    if invalidated.contains(&"Metadata") {
        return true;
    }
    match metadata {
        None => false,
        Some(Variant::Dict(values)) => {
            values.get::<_, &Variant>(&"mpris:trackid").ok() != Some(track)
        }
        _ => true,
    }
}

fn interrupted(
    message: &zbus::Message,
    awaiting_pause: Option<&mut bool>,
    track: Option<&Variant<'_>>,
) -> bool {
    let body = message.body();
    let Ok((_, changed, invalidated)) =
        body.deserialize::<(&str, BTreeMap<&str, Variant>, Vec<&str>)>()
    else {
        return true;
    };
    if awaiting_pause.is_some() && track_changed(track, changed.get("Metadata"), &invalidated) {
        return true;
    }
    if invalidated.contains(&"PlaybackStatus") {
        // Only the first invalidation can be our own Pause, verified by the later Get.
        return !awaiting_pause.is_some_and(std::mem::take);
    }
    match (changed.get("PlaybackStatus"), awaiting_pause) {
        (None, _) => false,
        (Some(Variant::Str(value)), Some(awaiting_pause)) if value.as_str() == "Paused" => {
            *awaiting_pause = false;
            false
        }
        _ => true,
    }
}

// A status change during the output check invalidates the Playing snapshot.
// Another status query here would open the same window for a route change.
fn playback_changed(changes: &mut zbus::proxy::SignalStream<'_>) -> bool {
    use futures_util::{FutureExt, StreamExt};
    while let Some(change) = changes.next().now_or_never() {
        if change.is_none_or(|message| interrupted(&message, None, None)) {
            return true;
        }
    }
    false
}

async fn confirm_pause(properties: &Proxy<'_>) -> Result<zbus::message::Sequence> {
    let args = ("org.mpris.MediaPlayer2.Player", "PlaybackStatus");
    loop {
        let reply = properties.call_method("Get", &args).await?;
        if matches!(reply.body().deserialize::<zbus::Variant>()?, zbus::Variant::Str(s) if s.as_str() == "Paused")
        {
            return Ok(reply.recv_position());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

fn monitor_pause(
    mut changes: zbus::proxy::SignalStream<'static>,
    confirmed: zbus::message::Sequence,
    track: Option<OwnedVariant>,
) -> tokio::task::JoinHandle<()> {
    use futures_util::StreamExt;
    tokio::spawn(async move {
        // Use bus order even when the monitor starts after signals have queued.
        let mut awaiting_pause = true;
        let _ = tokio::time::timeout(Duration::from_secs(30), async {
            while let Some(message) = changes.next().await {
                awaiting_pause &= message.recv_position() < confirmed;
                if interrupted(&message, Some(&mut awaiting_pause), track.as_deref()) {
                    break;
                }
            }
        })
        .await;
    })
}

pub struct Paused {
    monitor: tokio::task::JoinHandle<()>,
    owner: String,
    track: Option<OwnedVariant>,
    output: String,
    index: u64,
    stream: u64,
    when: Instant,
}

impl Drop for Paused {
    fn drop(&mut self) {
        self.monitor.abort();
    }
}

enum ResumeTrigger {
    Reinsertion,
    Conversation,
}

impl Paused {
    fn active(&self) -> bool {
        !self.monitor.is_finished() && self.when.elapsed() < Duration::from_secs(30)
    }

    pub fn matches(&self, sink: &Sink, streams: &[Value]) -> bool {
        self.paused_stream(sink, streams, false).is_some()
    }

    fn paused_stream<'a>(
        &self,
        sink: &Sink,
        streams: &'a [Value],
        chromium: bool,
    ) -> Option<&'a Value> {
        if !self.active() || (&self.output, self.index) != (&sink.name, sink.index) {
            return None;
        }
        let stream = self.original_input(streams)?;
        (stream["corked"].as_bool()? || chromium).then_some(stream)
    }

    // The original input must be present exactly once. Every other input must be idle.
    fn original_input<'a>(&self, streams: &'a [Value]) -> Option<&'a Value> {
        let mut candidates = streams
            .iter()
            .filter(|s| s["index"] == self.stream || s["corked"] != true);
        let stream = candidates.next()?;
        if candidates.next().is_some() {
            return None;
        }
        (stream["index"] == self.stream && stream["sink"] == self.index).then_some(stream)
    }

    pub async fn resume(self, bus: &Connection, sink: &Sink, streams: &[Value]) -> Result<()> {
        self.resume_with(bus, ResumeTrigger::Reinsertion, async {
            Ok((sink.clone(), streams.to_vec()))
        })
        .await
    }

    async fn resume_on(
        self,
        bus: &Connection,
        address: bluer::Address,
        trigger: ResumeTrigger,
    ) -> Result<()> {
        self.resume_with(bus, trigger, async {
            Ok((Sink::find(address).await?, streams().await?))
        })
        .await
    }

    async fn resume_with(
        self,
        bus: &Connection,
        trigger: ResumeTrigger,
        route: impl Future<Output = Result<(Sink, Vec<Value>)>>,
    ) -> Result<()> {
        if !self.active() {
            return Ok(());
        }
        let owners = media_owners(&DBusProxy::new(bus).await?).await?;
        if owners.get(&self.owner).is_none_or(|owner| owner.remote) {
            return Ok(());
        }
        let proxy = transport(bus, &self.owner).await?;
        if proxy.get_property::<String>("PlaybackStatus").await? != "Paused"
            || track_id(&proxy).await? != self.track
        {
            return Ok(());
        }
        // Players can withdraw or appear while status and metadata are in flight.
        let players = players(bus).await?;
        // Chromium can feed silence for ten seconds after reporting Paused.
        let chromium =
            matches!(trigger, ResumeTrigger::Reinsertion) && players.chromium.contains(&self.owner);
        // The paused input may move while the MPRIS calls are in flight.
        let (sink, streams) = route.await?;
        if let Some(stream) = self.paused_stream(&sink, &streams, chromium)
            && owner_of(&players.local, stream).as_ref() == Some(&self.owner)
        {
            proxy.call_noreply("Play", &()).await?;
        }
        Ok(())
    }
}

/// Pause a single playing stream using the caller's routing snapshot.
pub async fn pause_routed(
    bus: &Connection,
    sink: &Sink,
    streams: &[Value],
) -> Result<Option<Paused>> {
    pause_checked(bus, sink, streams, None).await
}

async fn pause_on(bus: &Connection, address: bluer::Address) -> Result<Option<Paused>> {
    let sink = Sink::find(address).await?;
    pause_checked(bus, &sink, &streams().await?, Some(address)).await
}

pub(super) async fn confirmed_profile_app(
    bus: &Connection,
    address: bluer::Address,
    sink: &Sink,
    streams: &[Value],
) -> Result<Option<String>> {
    let Some(mut playing) = Playing::observe(bus, sink, streams).await? else {
        return Ok(None);
    };
    let (players, inputs) = current_route(bus, address, sink).await?;
    if playback_changed(&mut playing.changes) {
        return Ok(None);
    }
    let Some(input) = playing.matching_stream(sink, &players, &inputs) else {
        return Ok(None);
    };
    let props = &input["properties"];
    if input["mute"] == true || super::has_process_identity(props) {
        return Ok(None);
    }
    Ok(props["application.icon_name"].as_str().map(str::to_owned))
}

async fn pause_checked(
    bus: &Connection,
    sink: &Sink,
    streams: &[Value],
    address: Option<bluer::Address>,
) -> Result<Option<Paused>> {
    let Some(mut playing) = Playing::observe(bus, sink, streams).await? else {
        return Ok(None);
    };
    // A stale first status reply must not give us permission to resume.
    let player = transport(bus, &playing.owner).await?;
    if player.get_property::<String>("PlaybackStatus").await? != "Playing" {
        return Ok(None);
    }
    if let Some(address) = address {
        let (players, inputs) = current_route(bus, address, sink).await?;
        if playing.matching_stream(sink, &players, &inputs).is_none() {
            return Ok(None);
        }
    }
    if playback_changed(&mut playing.changes) {
        return Ok(None);
    }
    let when = Instant::now();
    // Start the identity read before Pause, without delaying Pause for its reply.
    // If metadata cannot be read, leave the player paused without a resume ticket.
    let (track, pause) = tokio::join!(
        biased;
        track_id(&player),
        player.call::<_, _, ()>("Pause", &()),
    );
    pause?;
    let Ok(track) = track else {
        return Ok(None);
    };
    let Ok(confirmed) = tokio::time::timeout(
        Duration::from_millis(500),
        confirm_pause(&playing.properties),
    )
    .await
    else {
        return Ok(None);
    };
    Ok(Some(Paused {
        monitor: monitor_pause(playing.changes, confirmed?, track.clone()),
        track,
        owner: playing.owner,
        output: sink.name.clone(),
        index: sink.index,
        stream: playing.stream,
        when,
    }))
}

#[derive(Default)]
pub struct Playback {
    recent: Option<(u8, Paused)>,
    speech: Option<(Instant, Option<Paused>)>,
    last_press: Option<(crate::Press, Instant)>,
}

#[derive(Clone, Copy)]
pub struct Speech {
    pub mode: u8,
    pub limit: u8,
    pub start: bool,
    pub resume: bool,
}

#[derive(Clone, Copy)]
pub struct PausePolicy {
    pub enabled: bool,
    pub resume: bool,
    pub last_only: bool,
}

pub enum Wear {
    Removed { before: u8, resume: bool },
    Reinserted(u8),
}
impl Wear {
    pub fn with_policy(before: Option<u8>, after: Option<u8>, policy: PausePolicy) -> Option<Self> {
        Self::change(
            before,
            after,
            policy.enabled && (!policy.last_only || after == Some(0)),
            policy.resume,
        )
    }

    pub fn change(
        before: Option<u8>,
        after: Option<u8>,
        pause: bool,
        resume: bool,
    ) -> Option<Self> {
        let (before, after) = (before?, after?);
        match before.cmp(&after) {
            std::cmp::Ordering::Greater if pause => Some(Self::Removed { before, resume }),
            std::cmp::Ordering::Less if resume => Some(Self::Reinserted(after)),
            _ => None,
        }
    }
}

impl Playback {
    pub fn cancel_resume(&mut self) {
        self.recent = None
    }

    pub fn cancel_conversation(&mut self) {
        self.speech = None;
    }

    pub async fn conversation(
        &mut self,
        bus: &Connection,
        worker: &super::Conversation,
        speech: Speech,
    ) -> Result<()> {
        let Speech {
            mode,
            limit,
            start,
            resume,
        } = speech;
        match mode {
            0 => worker.limit(limit, start).await,
            1 => worker.relative(limit, start).await,
            2 if limit == 100 => {
                if let Some((_, Some(ticket))) = self.speech.take()
                    && resume
                {
                    ticket
                        .resume_on(bus, worker.address, ResumeTrigger::Conversation)
                        .await?;
                }
            }
            2 => self.pause_speech(bus, worker.address, speech).await?,
            _ => {}
        }
        Ok(())
    }

    async fn pause_speech(
        &mut self,
        bus: &Connection,
        address: bluer::Address,
        speech: Speech,
    ) -> Result<()> {
        // Count inactivity from the latest speech report, without extending the resume ticket.
        let now = Instant::now();
        if let Some((last, _)) = &mut self.speech
            && now.duration_since(*last) < Duration::from_secs(60)
        {
            *last = now;
            return Ok(());
        }
        if !speech.start {
            return Ok(());
        }
        self.cancel_resume();
        // An interrupted lookup must not suppress the next speech start.
        self.speech = None;
        let paused = pause_on(bus, address).await?;
        self.speech = Some((now, if speech.resume { paused } else { None }));
        Ok(())
    }

    pub async fn wear(
        &mut self,
        bus: &Connection,
        address: bluer::Address,
        change: Wear,
    ) -> Result<()> {
        match change {
            Wear::Removed { before, resume } => {
                if let Some(ticket) = pause_on(bus, address).await? {
                    self.recent = resume.then_some((before, ticket));
                }
            }
            Wear::Reinserted(after) => {
                if self.recent.as_ref().is_none_or(|(count, _)| after < *count) {
                    return Ok(());
                }
                let Some((_, ticket)) = self.recent.take() else {
                    return Ok(());
                };
                ticket
                    .resume_on(bus, address, ResumeTrigger::Reinsertion)
                    .await?;
            }
        }
        Ok(())
    }

    pub async fn skip(
        &mut self,
        bus: &Connection,
        address: bluer::Address,
        press: crate::Press,
    ) -> Result<()> {
        if self.last_press.is_some_and(|(last, time)| {
            last == press && time.elapsed() < Duration::from_millis(350)
        }) {
            return Ok(());
        }
        self.last_press = Some((press, Instant::now()));
        self.cancel_resume();
        self.cancel_conversation();
        let sink = Sink::find(address).await?;
        let target = skip_target(bus, &sink, &streams().await?, Some(address)).await?;
        send_skip(bus, target, press).await
    }
}

#[cfg(test)]
#[path = "../../tests/common/speech_window.rs"]
mod speech_window;

#[cfg(test)]
#[path = "../../tests/common/ownership.rs"]
mod ownership;
