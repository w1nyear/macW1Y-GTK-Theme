//! Decouple decoder bursts from the chunks pw-cat pulls from its pipe.
use std::{
    collections::VecDeque,
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

use super::{BLOCK, CADENCE};

// At 48 kHz pw-cat 1.4.2 requested 1444 bytes for its first 512 frames.
// Leave space for this silence alongside six packets after a delayed start.
const PRIMING_SILENCE: u64 = 1536;
const CAPACITY: u64 = 24 * BLOCK as u64 + PRIMING_SILENCE;
// Keep a packet in reserve while the clock settles. Three packets suffice
// after a stall since the decoder is already running.
const PRIME: usize = 13;
const RESUME_BLOCKS: usize = 12;
const HOLD: Duration = Duration::from_millis(90);
// Four 512-frame reads at 48 kHz can arrive while the producer is late
// by 42 ms. Move voice already in the queue into the pipe ahead of time.
const PIPE: u64 = 6 * BLOCK as u64;
// A 1024-frame read at 44.1 kHz takes about 2972 bytes. Round up to 24 ms.
const READ_RESERVE: u64 = 3072;
const FADE: usize = 128; // 2 ms at 64 kHz

type Pcm = Zeroizing<Vec<u8>>;

struct Frame {
    pcm: Pcm,
    join: bool,
}

pub(super) struct Playout {
    pending: VecDeque<Frame>,
    last: Instant,
    first: Option<Instant>,
    playing: bool,
    resume_left: Option<usize>,
    join_next: bool,
    tail: Zeroizing<[i16; FADE]>,
    clock: Clock,
}

impl Playout {
    pub(super) fn new(now: Instant) -> Self {
        Self {
            pending: VecDeque::new(),
            last: now,
            first: None,
            playing: false,
            resume_left: None,
            join_next: false,
            tail: Zeroizing::new([0; FADE]),
            clock: Clock::default(),
        }
    }

    pub(super) fn push(&mut self, pcm: &[u8; BLOCK], waiting: u64, now: Instant) {
        if self.playing {
            let interval = now - self.last;
            self.clock
                .observe(interval.as_secs_f64() / CADENCE.as_secs_f64());
            // A pause of one block ends the decoder burst. Bound it to
            // one packet period even if blocks keep arriving back to back.
            if interval >= CADENCE || self.first.is_some_and(|t| now - t >= CADENCE * 4) {
                self.resume_left = None;
            }
        }
        self.last = now;
        let depth = waiting + (self.pending.len() + 1) as u64 * BLOCK as u64;
        if depth > CAPACITY || self.resume_left == Some(0) {
            self.join_next = true;
            return;
        }
        self.first.get_or_insert(now);
        // Only decoded voice uses the three-packet allowance after a gap.
        if let Some(left) = &mut self.resume_left {
            *left -= 1;
        }
        self.pending.push_back(Frame {
            pcm: Zeroizing::new(pcm.to_vec()),
            join: std::mem::take(&mut self.join_next),
        });
    }

    pub(super) fn next(&mut self, waiting: u64, now: Instant) -> Option<Pcm> {
        if waiting >= PIPE {
            return None;
        }
        if self.ready(now)
            && let Some(frame) = self.pending.pop_front()
        {
            let depth = waiting as f64 / BLOCK as f64 + self.pending.len() as f64 + 1.0;
            let mut pcm = self.clock.adjust(frame.pcm, depth);
            self.blend(&mut pcm, frame.join || !self.playing);
            self.playing = true;
            return Some(pcm);
        }
        self.silence(waiting, now - self.last)
    }

    // pw-cat blocks until a complete read, including while reporting a pause.
    fn silence(&mut self, waiting: u64, idle: Duration) -> Option<Pcm> {
        if !self.playing {
            // Top up partial reads without stacking silence in front of voice.
            let missing = PRIMING_SILENCE.saturating_sub(waiting);
            return (missing > 0).then(|| Zeroizing::new(vec![0; missing as usize]));
        }
        // Supply a fade before the next read runs dry. A brief gap should
        // still accept the very next block and update the clock estimate.
        if waiting >= READ_RESERVE || idle < CADENCE * 4 {
            return None;
        }
        let mut silence = Zeroizing::new(vec![0; BLOCK]);
        self.blend(&mut silence, true);
        self.join_next = true;
        if idle >= Duration::from_millis(100) {
            self.first = None;
            self.playing = false;
            self.resume_left = Some(RESUME_BLOCKS);
        }
        Some(silence)
    }

    // A short utterance must drain even if it never fills the buffer.
    fn ready(&self, now: Instant) -> bool {
        let prime = if self.resume_left.is_some() {
            10
        } else {
            PRIME
        };
        self.playing
            || self.pending.len() >= prime
            || self.first.is_some_and(|start| now - start >= HOLD)
    }

    // Continue the preceding tail backwards under a short linear crossfade.
    fn blend(&mut self, pcm: &mut [u8], join: bool) {
        if join {
            for (i, (out, &prev)) in pcm.chunks_exact_mut(2).zip(self.tail.iter()).enumerate() {
                let t = i as i32;
                let end = FADE as i32 - 1;
                let mixed = (i32::from(prev) * (end - t) + sample(out) * t) / end;
                out.copy_from_slice(&(mixed as i16).to_le_bytes());
            }
        }
        for (prev, bytes) in self.tail.iter_mut().zip(pcm.rchunks_exact(2)) {
            *prev = sample(bytes) as i16;
        }
    }
}

fn sample(pcm: &[u8]) -> i32 {
    i16::from_le_bytes([pcm[0], pcm[1]]).into()
}

#[derive(Default)]
struct Clock {
    cushion: f64,
    error: f64,
    fraction: f64,
}

impl Clock {
    // Target 75–90 ms. Raise it immediately for late packets, then let
    // the extra two blocks decay over about eight seconds of regular input.
    fn observe(&mut self, interval: f64) {
        self.cushion = (self.cushion - 1.0 / 512.0)
            .max(interval - 8.0)
            .clamp(0.0, 2.0);
    }

    fn adjust(&mut self, pcm: Pcm, depth: f64) -> Pcm {
        // Smooth over ~1 second. One sample per block covers 2083 ppm.
        // Only a sustained backlog needs faster catch-up (at most 0.83%).
        self.error += (10.0 + self.cushion - depth - self.error) / 128.0;
        self.fraction += (self.error * 0.5).clamp(-4.0, 1.0);
        let change = self.fraction.trunc() as i32;
        self.fraction -= f64::from(change);
        if change == 0 {
            return pcm;
        }
        // Interpolate across the block, keeping both endpoints unchanged.
        let last = BLOCK / 2 - 1;
        let end = (last as i32 + change) as usize;
        let mut out = Zeroizing::new(Vec::with_capacity((end + 1) * 2));
        for i in 0..end {
            let bytes = &pcm[(i * last / end) * 2..];
            let t = (i * last % end) as i32;
            let value = sample(bytes) + (sample(&bytes[2..]) - sample(bytes)) * t / end as i32;
            out.extend((value as i16).to_le_bytes());
        }
        out.extend(&pcm[BLOCK - 2..]);
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn late_packets_grow_the_reserve_then_regular_arrivals_release_it() {
        let mut clock = Clock::default();
        // Hold the queue at 75 ms so only the arrival pattern changes.
        let mut produced = |interval, blocks| {
            let mut bytes = 0;
            for i in 0..blocks {
                clock.observe(if i % 40 == 0 { interval } else { 1.0 });
                bytes += clock.adjust(Zeroizing::new(vec![0; BLOCK]), 10.0).len();
            }
            bytes
        };
        assert_eq!(produced(1.0, 400), 400 * BLOCK);
        assert!(produced(9.6, 400) > 400 * BLOCK);
        produced(1.0, 2400);
        assert_eq!(produced(1.0, 400), 400 * BLOCK);
    }

    #[test]
    fn follows_both_clock_directions() {
        simulate_clock(-250);
        simulate_clock(250);
    }

    fn simulate_clock(ppm: i32) {
        let mut now = Instant::now();
        let mut audio = Playout::new(now);
        let mut waiting = 0.0;
        let mut step = |i| {
            if i % 4 == 0 {
                for _ in 0..4 {
                    audio.push(&[1; BLOCK], waiting as u64, now);
                }
            }
            let adjustment = refill(&mut audio, &mut waiting, now);
            waiting = (waiting - BLOCK as f64 * (1.0 + f64::from(ppm) / 1e6)).max(0.0);
            assert!(i <= 12 || waiting > 0.0, "starved at {i}");
            now += CADENCE;
            adjustment
        };
        // Let the buffer settle for 30 seconds, then measure three minutes.
        for i in 0..4000 {
            step(i);
        }
        let correction: i32 = (4000..28_000).map(step).sum();
        // +/-250 ppm would have slipped by six blocks with no correction.
        let expected = 6 * BLOCK as i32 * ppm.signum();
        assert!(
            (correction - expected).abs() < BLOCK as i32,
            "{correction} vs {expected}"
        );
    }

    fn refill(audio: &mut Playout, waiting: &mut f64, now: Instant) -> i32 {
        let mut correction = 0;
        while let Some(pcm) = audio.next(*waiting as u64, now) {
            correction += pcm.len() as i32 - BLOCK as i32;
            *waiting += pcm.len() as f64;
        }
        correction
    }

    #[test]
    fn a_burst_keeps_the_opening_and_blends_after_a_drop() {
        let start = Instant::now();
        let mut audio = Playout::new(start);
        let waiting = audio.next(0, start).unwrap().len() as u64;
        // A 42 ms delay, then a catch-up before the next 44.1 kHz graph read.
        let arrivals = [42000, 72000, 102000, 132000, 132100, 150000];
        for i in 0..24 {
            let at = start + Duration::from_micros(arrivals[i / 4]);
            audio.push(&[i as u8 + 1; BLOCK], waiting, at);
        }
        let now = start + Duration::from_millis(150);
        audio.push(&[25; BLOCK], waiting, now);
        for byte in 1..=24 {
            let frame = audio.next(0, now).unwrap();
            assert_eq!(frame.last(), Some(&byte));
        }
        assert!(audio.next(0, now).is_none());
        audio.push(&[80; BLOCK], 0, now);
        let resumed = audio.next(0, now).unwrap();
        assert_eq!(resumed[..2], [24; 2]);
        assert_eq!(resumed[resumed.len() - 2..], [80; 2]);
    }

    #[test]
    fn a_radio_stall_does_not_restore_the_full_startup_delay() {
        let start = Instant::now();
        let mut audio = Playout::new(start);
        audio.push(&[1; BLOCK], 0, start);
        let now = start + Duration::from_millis(300);
        audio.next(0, now).unwrap(); // last voice
        audio.next(0, now).unwrap(); // gap
        for _ in 0..40 {
            audio.push(&[1; BLOCK], 0, now);
        }
        let mut blocks = 0;
        while audio.next(0, now).is_some() {
            blocks += 1;
        }
        assert_eq!(blocks, 12);
    }

    #[test]
    fn priming_silence_does_not_displace_voice_after_a_stall() {
        let start = Instant::now();
        let mut audio = Playout::new(start);
        audio.push(&[1; BLOCK], 0, start);
        let now = start + Duration::from_millis(300);
        audio.next(0, now).unwrap(); // last voice
        audio.next(0, now).unwrap(); // fade out
        let mut waiting = audio.next(0, now).unwrap().len() as u64;
        let mut heard = Vec::new();
        // Three packets arrive together. The next one is 2 ms early.
        for byte in 1..=16 {
            if byte == 13 {
                waiting -= 1366 + 1364; // two graph reads at 48 kHz
            }
            let at = if byte <= 12 {
                now
            } else {
                now + Duration::from_millis(28)
            };
            audio.push(&[byte; BLOCK], waiting, at);
            while let Some(pcm) = audio.next(waiting, at) {
                waiting += pcm.len() as u64;
                heard.push(*pcm.last().unwrap());
            }
        }
        let end = now + Duration::from_millis(28);
        while let Some(pcm) = audio.next(0, end) {
            heard.push(*pcm.last().unwrap());
        }
        assert_eq!(heard, (1..=16).collect::<Vec<_>>());
    }

    #[test]
    fn fade_precedes_an_empty_read_without_restarting_on_late_delivery() {
        let start = Instant::now();
        let mut audio = Playout::new(start);
        for _ in 0..PRIME {
            audio.push(&[32; BLOCK], 0, start);
        }
        for _ in 0..PRIME {
            audio.next(0, start).unwrap();
        }
        // A reader may need 512 frames at 64 kHz or 1024 at 44.1 kHz.
        for (waiting, read) in [(2744, 2972), (632, 1024)] {
            let fade = audio
                .next(waiting, start + Duration::from_millis(60))
                .unwrap();
            assert!(fade.len() as u64 + waiting >= read);
        }
        let late = start + Duration::from_millis(78);
        audio.push(&[2; BLOCK], 0, late);
        assert_eq!(audio.next(0, late).unwrap().last(), Some(&2));
    }

    #[test]
    fn gaps_have_no_hard_edges() {
        let start = Instant::now();
        let mut audio = Playout::new(start);
        audio.push(&[64; BLOCK], 0, start);
        let now = start + Duration::from_millis(100);
        let voice = audio.next(0, now).unwrap();
        let gap = audio.next(0, now).unwrap();
        assert_eq!(voice[voice.len() - 2..], gap[..2]);
        assert_eq!(gap[BLOCK - 2..], [0, 0]);
        audio.push(&[192; BLOCK], 0, now);
        let resumed = audio.next(0, now + Duration::from_millis(100)).unwrap();
        assert_eq!(resumed[..2], [0, 0]);
        assert_eq!(resumed[resumed.len() - 2..], [192, 192]);
    }
}
