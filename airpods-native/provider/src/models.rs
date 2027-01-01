use serde::Serialize;

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Design {
    Classic,
    Third,
    Open,
    Pro,
    Pro3,
    Max,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
pub struct Model {
    pub name: &'static str,
    pub number: &'static str,
    pub controls: &'static [&'static str],
    pub headphones: bool,
    pub design: Design,
    /// Whether to offer the HD microphone. docs/microphone.md lists the evidence.
    pub recording: bool,
}

const BASIC: &[&str] = &["microphone"];
const STEM: &[&str] = &["microphone", "press", "hold", "calls", "chime"];
const PRO: &[&str] = &[
    "microphone",
    "press",
    "hold",
    "calls",
    "chime",
    "one",
    "mode",
    "cycle",
];
macro_rules! adaptive_controls {
    ($($extra:literal),*) => {
        &["microphone", "press", "hold", "calls", "chime", "one", "mode", "cycle",
          "level", "conversation", "personal", "stem", $($extra),*]
    };
}
const ADAPTIVE: &[&str] = adaptive_controls!();
const ADAPTIVE_SWIPE: &[&str] = adaptive_controls!("swipe", "swipeInterval");
const PRO_ADAPTIVE: &[&str] = adaptive_controls!("swipe", "swipeInterval", "allowOff");
const PRO_3: &[&str] = adaptive_controls!("swipe", "swipeInterval", "allowOff", "optimized");
const MAX: &[&str] = &["press", "hold", "calls", "chime", "crown", "mode", "cycle"];
const MAX_ADAPTIVE: &[&str] = &[
    "press",
    "hold",
    "calls",
    "chime",
    "crown",
    "mode",
    "cycle",
    "level",
    "conversation",
    "personal",
];

struct Family {
    name: &'static str,
    numbers: &'static [&'static str],
    controls: &'static [&'static str],
    design: Design,
    recording: bool,
}

pub(crate) const PRO_2: &str = "AirPods Pro 2";

const FAMILIES: &[Family] = &[
    Family {
        name: "AirPods 1",
        numbers: &["A1523", "A1722"],
        controls: BASIC,
        design: Design::Classic,
        recording: false,
    },
    Family {
        name: "AirPods 2",
        numbers: &["A2032", "A2031"],
        controls: BASIC,
        design: Design::Classic,
        recording: false,
    },
    Family {
        name: "AirPods 3",
        numbers: &["A2565", "A2564"],
        controls: STEM,
        design: Design::Third,
        recording: false,
    },
    Family {
        name: "AirPods 4",
        numbers: &["A3053", "A3050", "A3054"],
        controls: STEM,
        design: Design::Open,
        recording: true,
    },
    Family {
        name: "AirPods 4 (ANC)",
        numbers: &["A3056", "A3055", "A3057"],
        controls: ADAPTIVE,
        design: Design::Open,
        recording: true,
    },
    Family {
        name: "AirPods 5",
        numbers: &["A3531", "A3532", "A3533"],
        controls: ADAPTIVE,
        design: Design::Open,
        recording: true,
    },
    Family {
        name: "AirPods 5 with Wireless Charging Case",
        numbers: &["A3439", "A3440", "A3441"],
        controls: ADAPTIVE_SWIPE,
        design: Design::Open,
        recording: true,
    },
    Family {
        name: "AirPods Pro 1",
        numbers: &["A2084", "A2083"],
        controls: PRO,
        design: Design::Pro,
        recording: false,
    },
    Family {
        name: PRO_2,
        numbers: &["A2931", "A2699", "A2698", "A3047", "A3048", "A3049"],
        controls: PRO_ADAPTIVE,
        design: Design::Pro,
        recording: true,
    },
    Family {
        name: "AirPods Pro 3",
        numbers: &["A3063", "A3064", "A3065"],
        controls: PRO_3,
        design: Design::Pro3,
        recording: true,
    },
    Family {
        name: "AirPods Max 1",
        numbers: &["A2096", "A3184"],
        controls: MAX,
        design: Design::Max,
        recording: false,
    },
    Family {
        name: "AirPods Max 2",
        numbers: &["A3454"],
        controls: MAX_ADAPTIVE,
        design: Design::Max,
        recording: true,
    },
];

impl Model {
    pub fn lookup(number: &str) -> Option<Self> {
        FAMILIES.iter().find_map(|family| {
            let number = family.numbers.iter().find(|&&n| n == number)?;
            Some(Self {
                name: family.name,
                number,
                controls: family.controls,
                headphones: family.design == Design::Max,
                design: family.design,
                recording: family.recording,
            })
        })
    }
}

#[derive(Default, PartialEq)]
pub struct Details {
    pub alias: Option<String>,
    pub serials: [Option<String>; 3],
}

impl std::fmt::Debug for Details {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Details [private]")
    }
}

fn field(bytes: &[u8]) -> Option<&str> {
    let value = std::str::from_utf8(bytes.strip_suffix(&[0])?).ok()?.trim();
    (!value.is_empty() && !value.chars().any(char::is_control)).then_some(value)
}

impl crate::Device {
    pub(crate) fn identify(&mut self, data: &[u8]) -> bool {
        let fields: Vec<_> = data.split_inclusive(|b| *b == 0).take(11).collect();
        let read = |i: usize| field(fields.get(i)?);
        let (Some(number), Some(_)) = (read(1), read(2)) else {
            return false;
        };
        let Some(model) = Model::lookup(number) else {
            return self.model.is_none();
        };
        if self.model.is_some_and(|current| current.name != model.name) {
            return false;
        }
        self.set_shape(model.headphones);
        self.model = Some(model);
        if let Some(byte) = self.early_swipe_interval.take(model) {
            self.update(crate::SWIPE_INTERVAL, [byte, 0]);
        }
        self.details.alias = read(0).map(str::to_owned);
        self.details.serials = [3, 8, 9].map(|i| read(i).map(str::to_owned));
        self.firmware = read(4).map(str::to_owned);
        // Keep the updater and serial slots private. LibrePods reports the numeric
        // field after both bud serials as version 3.
        let version3 = read(10).filter(|s| s.bytes().all(|b| b.is_ascii_digit()));
        self.extra_firmware = [read(5), read(6), version3].map(|s| s.map(str::to_owned));
        true
    }

    pub fn rename(&self, name: &str) -> Option<Vec<u8>> {
        let name = name.trim();
        if self.model.is_none() || name.is_empty() || name.chars().any(char::is_control) {
            return None;
        }
        let mut frame = vec![4, 0, 4, 0, 0x1a, 0, 1, u8::try_from(name.len()).ok()?, 0];
        frame.extend_from_slice(name.as_bytes());
        Some(frame)
    }
    fn confirmed_enabled(&self, key: &str) -> bool {
        // A rapid off/on sequence can leave a stale positive report.
        self.settings.get(key) == Some(&1) && self.pending_edits.control(key).is_none()
    }

    fn off_allowed(&self) -> bool {
        !self.supports("allowOff") || self.confirmed_enabled("allowOff")
    }

    pub fn cycle_mask(&self) -> u8 {
        if !self.supports("cycle") {
            return 0;
        }
        let supported = if self.supports("level") { 0xf } else { 0x7 };
        if self.off_allowed() {
            supported
        } else {
            supported & !1
        }
    }

    pub fn available_modes(&self) -> Vec<u8> {
        if !self.supports("mode") {
            return Vec::new();
        }
        let single = !self.headphones && self.worn == Some(1);
        let reduced = single && !self.confirmed_enabled("one");
        let mut modes = vec![3];
        if !reduced {
            modes.push(2);
            if self.supports("level") {
                modes.push(4);
            }
        }
        if self.off_allowed() {
            modes.push(1);
        }
        modes
    }
}
