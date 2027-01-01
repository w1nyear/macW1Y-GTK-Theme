use super::{Sink, scaled};
use anyhow::{Context, Result};
use tokio::{
    sync::{mpsc, oneshot},
    time::{Duration, Instant, sleep_until},
};

#[derive(Clone, Copy, Default)]
pub struct ConversationPolicy {
    pub mode: u8,
    pub volume: u8,
    pub resume: bool,
}

impl ConversationPolicy {
    pub fn speech(self, device: &crate::Device, frame: &[u8]) -> Option<super::Speech> {
        let [4, 0, 4, 0, 0x4b, 0, _, _, _, status] = frame else {
            return None;
        };
        let level = if self.mode == 2 { 1 } else { self.volume };
        if level == 0 || !device.supports("conversation") {
            return None;
        }
        if device.conversation_disabled() {
            return None;
        }
        let (limit, resume) = match status {
            1 | 3 => (level, self.resume),
            2 => (((u16::from(level) * 3 / 5) as u8).max(1), self.resume),
            4 | 6 | 7 => (100, self.resume),
            // These can also follow removal or case closure. Restore volume only.
            8 | 9 => (100, false),
            _ => return None,
        };
        Some(super::Speech {
            mode: self.mode,
            limit,
            start: *status == 1,
            resume,
        })
    }
}

#[derive(Clone, Copy)]
enum Level {
    Cap(u8),
    Relative(u8),
}

pub struct Fade {
    name: String,
    index: u64,
    channel_map: Option<String>,
    stereo_a2dp: bool,
    original: [u32; 2],
    expected: u32,
    target: u32,
    steps: u32,
}

impl Fade {
    pub fn start(sink: &Sink, limit: u8) -> Option<Self> {
        Self::begin(sink, Level::Cap(limit))
    }
    fn begin(sink: &Sink, level: Level) -> Option<Self> {
        let original = sink.raw?;
        let expected = original[0].max(original[1]);
        // Manual changes can lower amplified audio, but never restore it automatically.
        if expected > 65536 {
            return None;
        }
        let mut fade = Self {
            name: sink.name.clone(),
            index: sink.index,
            channel_map: sink.channel_map.clone(),
            stereo_a2dp: sink.stereo_a2dp,
            original,
            expected,
            target: expected,
            steps: 0,
        };
        fade.adjust(level);
        Some(fade)
    }
    pub fn target(&mut self, limit: u8) {
        self.adjust(Level::Cap(limit))
    }
    fn peak(&self) -> u32 {
        self.original[0].max(self.original[1])
    }
    fn adjust(&mut self, level: Level) {
        let original = self.peak();
        self.target = match level {
            Level::Cap(limit) => original.min(u32::from(limit) * 65536 / 100),
            Level::Relative(percent) => original * u32::from(percent.min(100)) / 100,
        };
        self.steps = 4;
    }
    // Scale from the initial levels each time so rounding never accumulates.
    fn levels(&self, peak: u32) -> [u32; 2] {
        scaled(self.original, peak)
    }
    fn owns(&self, sink: &Sink) -> bool {
        self.name == sink.name
            && self.index == sink.index
            && self.channel_map == sink.channel_map
            && sink.raw.is_some_and(|raw| self.matches_volume(raw))
    }
    fn matches_volume(&self, raw: [u32; 2]) -> bool {
        let expected = self.levels(self.expected);
        if raw == expected {
            return true;
        }
        if !self.stereo_a2dp || self.original == expected {
            return false;
        }
        // AVRCP carries the louder channel as one 7-bit gain. PipeWire scales
        // both channels by the reported ratio, so the quieter one may round by
        // one unit. Any larger difference is a manual balance change.
        let gain = (self.expected * 127 + 32768) / 65536;
        [gain * 65536 / 127, (gain * 65536 + 63) / 127]
            .into_iter()
            .any(|peak| {
                raw[0].max(raw[1]) == peak
                    && raw
                        .iter()
                        .zip(self.levels(peak))
                        .all(|(r, l)| r.abs_diff(l) <= 1)
            })
    }
    pub fn step(&mut self, sink: &Sink) -> Option<u32> {
        if !self.owns(sink) || self.steps == 0 {
            return None;
        }
        self.expected = (self.expected * (self.steps - 1) + self.target) / self.steps;
        self.steps -= 1;
        Some(self.expected)
    }
    async fn advance(&mut self, address: bluer::Address) -> bool {
        // Retry one mixer failure against a fresh output and the last successful
        // level. A different output or a manual volume change ends the fade.
        let previous = (self.expected, self.steps);
        for _ in 0..2 {
            match self.try_advance(address).await {
                Ok(owned) => return owned,
                Err(_) => (self.expected, self.steps) = previous,
            }
        }
        false
    }

    async fn try_advance(&mut self, address: bluer::Address) -> Result<bool> {
        let sink = Sink::find(address).await?;
        let Some(volume) = self.step(&sink) else {
            return Ok(false);
        };
        sink.set_levels(self.levels(volume)).await?;
        Ok(true)
    }
    // A dropped link removes the output with the volume still lowered.
    // Keep the fade for the next connection of this pair.
    async fn restore(mut self, address: bluer::Address) -> Option<Self> {
        self.target(100);
        self.steps = 1;
        if self.advance(address).await {
            return None;
        }
        self.park(address).await
    }
    // Only a missing output keeps a fade. Any other output is a newer choice.
    async fn park(mut self, address: bluer::Address) -> Option<Self> {
        if Sink::find(address).await.is_ok() {
            return None;
        }
        self.target(100);
        self.steps = 1;
        Some(self)
    }
    // The output returns after a reconnect, usually with a new index. Restore
    // only the level this fade set. Any other level is a newer choice.
    async fn relink(mut self, address: bluer::Address, give_up: Instant) -> Option<Self> {
        let Ok(sink) = Sink::find(address).await else {
            return (Instant::now() < give_up).then_some(self);
        };
        self.index = sink.index;
        // A failed write keeps the fade. The next check reads the mixer again.
        let previous = (self.expected, self.steps);
        if let Some(volume) = self.step(&sink)
            && sink.set_levels(self.levels(volume)).await.is_err()
        {
            (self.expected, self.steps) = previous;
            return (Instant::now() < give_up).then_some(self);
        }
        None
    }
}

enum Update {
    Limit(Level, bool),
    Manual(u8, oneshot::Sender<Result<()>>),
}

pub struct Conversation {
    pub address: bluer::Address,
    updates: mpsc::Sender<Update>,
    worker: tokio::task::JoinHandle<Option<Fade>>,
}
impl Conversation {
    pub fn new(address: bluer::Address) -> Self {
        Self::after_restore(address, None)
    }
    pub fn after_restore(
        address: bluer::Address,
        previous: Option<tokio::task::JoinHandle<Option<Fade>>>,
    ) -> Self {
        let (tx, rx) = mpsc::channel(8);
        // A fast reconnect can reuse the same sink. Queue mixer operations
        // behind the old fade without delaying AACP reports or commands.
        let worker = tokio::spawn(async move {
            let pending = match previous {
                Some(restore) => restore.await.ok().flatten(),
                None => None,
            };
            run(address, rx, pending).await
        });
        Self {
            address,
            updates: tx,
            worker,
        }
    }
    pub fn finish(self) -> tokio::task::JoinHandle<Option<Fade>> {
        drop(self.updates);
        self.worker
    }
    pub async fn shutdown(self) {
        let _ = self.finish().await;
    }
    pub async fn limit(&self, limit: u8, start: bool) {
        let _ = self
            .updates
            .send(Update::Limit(Level::Cap(limit), start))
            .await;
    }
    pub async fn relative(&self, percent: u8, start: bool) {
        let _ = self
            .updates
            .send(Update::Limit(Level::Relative(percent), start))
            .await;
    }
    // Serialize a slider change after any in-flight pactl request.
    pub async fn set_volume(&self, volume: u8) -> Result<()> {
        let (tx, rx) = oneshot::channel();
        self.updates
            .send(Update::Manual(volume, tx))
            .await
            .context(super::AUDIO_UNAVAILABLE)?;
        rx.await.context(super::AUDIO_UNAVAILABLE)?
    }
}

struct Transition {
    fade: Fade,
    next: Instant,
    deadline: Instant,
    restoring: bool,
}

impl Transition {
    fn new(fade: Fade) -> Self {
        let next = Instant::now();
        Self {
            fade,
            next,
            deadline: next + Duration::from_secs(60),
            restoring: false,
        }
    }

    fn set_limit(&mut self, level: Level) {
        self.fade.adjust(level);
        self.restoring = matches!(level, Level::Cap(100) | Level::Relative(100));
        self.next = Instant::now();
        self.deadline = self.next + Duration::from_secs(60);
    }

    async fn advance(&mut self, address: bluer::Address) -> bool {
        if self.next >= self.deadline {
            self.set_limit(Level::Cap(100))
        }
        if !self.fade.advance(address).await {
            return false;
        }
        if self.fade.steps == 0 {
            self.next = self.deadline;
            return !self.restoring;
        }
        self.next = Instant::now() + Duration::from_millis(45);
        true
    }
}

async fn update(
    active: &mut Option<Transition>,
    pending: &mut Option<Fade>,
    address: bluer::Address,
    change: Update,
) {
    match change {
        Update::Manual(volume, done) => {
            let result = async { Sink::find(address).await?.set("volume", volume).await }.await;
            // A failed slider edit leaves the previous volume ours to restore.
            if result.is_ok() {
                *active = None;
                *pending = None;
            }
            let _ = done.send(result);
        }
        Update::Limit(limit, start) => {
            if let Some(current) = active {
                if start || !current.restoring {
                    current.set_limit(limit)
                }
            } else if start && let Ok(sink) = Sink::find(address).await {
                *active = Fade::begin(&sink, limit).map(Transition::new);
            }
        }
    }
}

// A vanished output keeps the lowered level for its return.
async fn park(ended: Option<Transition>, address: bluer::Address) -> Option<Fade> {
    ended?.fade.park(address).await
}

// How long a new connection waits for its output before dropping a carried fade.
const RELINK: Duration = Duration::from_secs(20);

async fn run(
    address: bluer::Address,
    mut rx: mpsc::Receiver<Update>,
    mut pending: Option<Fade>,
) -> Option<Fade> {
    let mut active: Option<Transition> = None;
    let mut give_up = Instant::now() + RELINK;
    let mut recheck = Instant::now();
    loop {
        let change = if let Some(current) = &mut active {
            tokio::select! {
                change=rx.recv()=>change,
                _=sleep_until(current.next)=>{
                    if !current.advance(address).await {
                        pending = park(active.take(), address).await;
                        give_up = Instant::now() + RELINK;
                    }
                    continue
                }
            }
        } else if let Some(fade) = pending.take() {
            tokio::select! {
                change=rx.recv()=>{pending = Some(fade); change},
                _=sleep_until(recheck)=>{
                    pending = fade.relink(address, give_up).await;
                    recheck = Instant::now() + Duration::from_millis(500);
                    continue
                }
            }
        } else {
            rx.recv().await
        };
        let Some(change) = change else { break };
        // Settle a carried fade before a new one reads the current level.
        if let Some(fade) = pending.take() {
            pending = fade.relink(address, give_up).await;
        }
        update(&mut active, &mut pending, address, change).await;
    }
    match active {
        Some(current) => current.fade.restore(address).await,
        None => pending,
    }
}
