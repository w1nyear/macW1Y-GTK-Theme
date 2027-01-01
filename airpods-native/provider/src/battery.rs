mod discharge;
use crate::Device;
pub use discharge::Discharge;

struct Reading {
    slot: usize,
    level: Option<u8>,
    charging: bool,
    optimized: bool,
}

impl Reading {
    fn parse_report(data: &[u8], components: &[u8]) -> Option<[Option<Self>; 3]> {
        let mut readings = [None, None, None];
        for entry in data.as_chunks::<5>().0 {
            let reading = Self::parse(entry, components)?;
            let slot = reading.slot;
            if readings[slot].replace(reading).is_some() {
                return None;
            }
        }
        Some(readings)
    }

    fn parse(entry: &[u8], components: &[u8]) -> Option<Self> {
        let slot = components.iter().position(|&id| id == entry[0])?;
        let valid = matches!(entry[3], 1 | 2 | 5) && entry[2] <= 100;
        Some(Self {
            slot,
            level: valid.then_some(entry[2]),
            charging: valid && entry[3] == 1,
            optimized: valid && entry[3] == 5,
        })
    }
}

impl Device {
    fn on_power(&self, slot: usize) -> bool {
        self.charging[slot] || self.optimized[slot]
    }

    pub(crate) fn set_shape(&mut self, headphones: bool) {
        if self.headphones != headphones {
            self.headphones = headphones;
            self.levels = [None; 3];
            self.charging = [false; 3];
            self.optimized = [false; 3];
            self.reported = [false; 3];
        }
    }

    pub(crate) fn batteries(&mut self, count: u8, data: &[u8]) -> bool {
        if !(1..=3).contains(&count) || data.len() != usize::from(count) * 5 {
            return false;
        }
        let headphones = matches!(data, [1, _, _, _, _]);
        if self
            .model
            .is_some_and(|model| model.headphones != headphones)
        {
            return false;
        }
        let components: &[u8] = if headphones { &[1] } else { &[4, 2, 8] };
        // A bad component invalidates the entire report, including any shape change.
        let Some(readings) = Reading::parse_report(data, components) else {
            return false;
        };
        self.set_shape(headphones);
        self.reported = [false; 3];
        for reading in readings.into_iter().flatten() {
            self.reported[reading.slot] = true;
            self.levels[reading.slot] = reading.level;
            self.charging[reading.slot] = reading.charging;
            self.optimized[reading.slot] = reading.optimized;
        }
        true
    }
}

#[derive(Default)]
pub(crate) struct Alerts {
    warned: [[bool; 2]; 2],
}

impl Alerts {
    pub fn update(&mut self, device: &Device) -> Option<u8> {
        self.warned
            .iter_mut()
            .enumerate()
            .filter(|(slot, _)| device.reported[*slot])
            .filter_map(|(slot, warnings)| {
                let level = device.levels[slot]?;
                let charging = device.on_power(slot);
                // Update both thresholds when one report crosses both.
                let notify = Self::crossed(&mut warnings[0], 20, level, charging)
                    | Self::crossed(&mut warnings[1], 10, level, charging);
                notify.then_some(level)
            })
            .min()
    }

    fn crossed(warned: &mut bool, threshold: u8, level: u8, charging: bool) -> bool {
        if level > threshold + 3 {
            *warned = false;
        }
        if charging || level > threshold {
            return false;
        }
        !std::mem::replace(warned, true)
    }
}
