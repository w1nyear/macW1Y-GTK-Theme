//! Calendar dates. A moment is kept as the seconds of the local clock where the picture was taken
//! (the way EXIF writes it), so days never shift when the computer travels.
use crate::i18n::Lang;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Civil { pub y: i32, pub m: u32, pub d: u32, pub h: u32, pub min: u32, pub s: u32 }

pub fn days_from_civil(y: i32, m: u32, d: u32) -> i64 {
    let y = y as i64 - (m <= 2) as i64;
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * ((m as i64 + 9) % 12) + 2) / 5 + d as i64 - 1;
    era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468
}

pub fn civil(t: i64) -> Civil {
    let (days, sec) = (t.div_euclid(86400), t.rem_euclid(86400) as u32);
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    Civil {
        y: (yoe + era * 400 + (m <= 2) as i64) as i32, m, d: (doy - (153 * mp + 2) / 5 + 1) as u32,
        h: sec / 3600, min: sec / 60 % 60, s: sec % 60,
    }
}

fn leap(y: i32) -> bool { y % 4 == 0 && (y % 100 != 0 || y % 400 == 0) }
pub fn month_len(y: i32, m: u32) -> u32 {
    match m { 2 => 28 + leap(y) as u32, 4 | 6 | 9 | 11 => 30, _ => 31 }
}

impl Civil {
    pub fn secs(&self) -> i64 {
        days_from_civil(self.y, self.m, self.d) * 86400 + (self.h * 3600 + self.min * 60 + self.s) as i64
    }
    pub fn valid(&self) -> bool {
        (1800..=9999).contains(&self.y) && (1..=12).contains(&self.m) && self.d >= 1
            && self.d <= month_len(self.y, self.m) && self.h < 24 && self.min < 60 && self.s < 60
    }
}

/// "2026:09:12 14:03:55" of EXIF and "2026-09-12T14:03:55.000Z" of ISO 8601
pub fn parse(s: &str) -> Option<i64> {
    let b = s.trim().as_bytes();
    if b.len() < 10 { return None; }
    let n = |a: usize, l: usize| -> Option<u32> {
        let p = b.get(a..a + l)?;
        if !p.iter().all(u8::is_ascii_digit) { return None; }
        std::str::from_utf8(p).ok()?.parse().ok()
    };
    let (h, min, s) = if b.len() >= 19 { (n(11, 2)?, n(14, 2)?, n(17, 2)?) } else { (0, 0, 0) };
    let c = Civil { y: n(0, 4)? as i32, m: n(5, 2)?, d: n(8, 2)?, h, min, s: s.min(59) };
    c.valid().then(|| c.secs())
}

/// A moment in UTC (a file's time) on the local clock
pub fn utc_to_local(t: i64) -> i64 {
    unsafe {
        let tt = t as libc::time_t;
        let mut tm: libc::tm = std::mem::zeroed();
        if libc::localtime_r(&tt, &mut tm).is_null() { return t; }
        t + tm.tm_gmtoff as i64
    }
}
pub fn now_utc() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64)
}
pub fn now_local() -> i64 { utc_to_local(now_utc()) }

const SHORT: [[&str; 12]; 3] = [
    ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
    ["янв.", "февр.", "мар.", "апр.", "мая", "июн.", "июл.", "авг.", "сент.", "окт.", "нояб.", "дек."],
    ["січ.", "лют.", "бер.", "квіт.", "трав.", "черв.", "лип.", "серп.", "вер.", "жовт.", "лист.", "груд."],
];
const ALONE: [[&str; 12]; 3] = [
    ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
    ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"],
    ["Січень", "Лютий", "Березень", "Квітень", "Травень", "Червень", "Липень", "Серпень", "Вересень", "Жовтень", "Листопад", "Грудень"],
];
const OF: [[&str; 12]; 3] = [
    ALONE[0],
    ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"],
    ["січня", "лютого", "березня", "квітня", "травня", "червня", "липня", "серпня", "вересня", "жовтня", "листопада", "грудня"],
];

pub fn month_name(m: u32, l: Lang) -> &'static str { ALONE[l as usize][(m as usize - 1).min(11)] }
pub fn month_year(t: i64, l: Lang) -> String {
    let c = civil(t);
    format!("{} {}", month_name(c.m, l), c.y)
}
/// "Apr 13, 2021", "13 апр. 2021 г."
pub fn short(t: i64, l: Lang) -> String {
    let c = civil(t);
    let m = SHORT[l as usize][c.m as usize - 1];
    match l {
        Lang::En => format!("{m} {}, {}", c.d, c.y),
        Lang::Ru => format!("{} {m} {} г.", c.d, c.y),
        Lang::Uk => format!("{} {m} {} р.", c.d, c.y),
    }
}
/// "April 13, 2021", "13 апреля 2021 г."
pub fn long(t: i64, l: Lang) -> String {
    let c = civil(t);
    let m = OF[l as usize][c.m as usize - 1];
    match l {
        Lang::En => format!("{m} {}, {}", c.d, c.y),
        Lang::Ru => format!("{} {m} {} г.", c.d, c.y),
        Lang::Uk => format!("{} {m} {} р.", c.d, c.y),
    }
}
/// The line under the title of the library: one day, or from the first to the last
pub fn range(a: i64, b: i64, l: Lang) -> String {
    let (x, y) = (short(a.min(b), l), short(a.max(b), l));
    if x == y { x } else { format!("{x} – {y}") }
}
pub fn time(t: i64, h12: bool) -> String {
    let c = civil(t);
    if !h12 { return format!("{:02}:{:02}:{:02}", c.h, c.min, c.s); }
    format!("{}:{:02}:{:02} {}", (c.h + 11) % 12 + 1, c.min, c.s, if c.h < 12 { "AM" } else { "PM" })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn round_trip_over_four_centuries() {
        let mut t = days_from_civil(1799, 12, 31) * 86400;
        while t < days_from_civil(2200, 1, 2) * 86400 {
            assert_eq!(civil(t).secs(), t);
            t += 86400 * 3 + 12345;
        }
        assert_eq!(civil(0), Civil { y: 1970, m: 1, d: 1, h: 0, min: 0, s: 0 });
        assert_eq!(days_from_civil(2000, 2, 29) + 1, days_from_civil(2000, 3, 1));
    }
    #[test]
    fn parses_what_cameras_write() {
        let t = Civil { y: 2026, m: 9, d: 12, h: 14, min: 3, s: 55 }.secs();
        assert_eq!(parse("2026:09:12 14:03:55"), Some(t));
        assert_eq!(parse("2026-09-12T14:03:55.000000Z"), Some(t));
        for bad in ["0000:00:00 00:00:00", "    :  :     :  :  ", "", "2026:02:30 10:00:00", "дата такая-то"] {
            assert_eq!(parse(bad), None, "{bad}");
        }
    }
    #[test]
    fn words_in_three_languages() {
        let (a, b) = (parse("2021-04-13").unwrap(), parse("2026-09-09").unwrap());
        assert_eq!(range(a, b, Lang::En), "Apr 13, 2021 – Sep 9, 2026");
        assert_eq!(range(b, b, Lang::En), "Sep 9, 2026");
        assert_eq!(long(a, Lang::Ru), "13 апреля 2021 г.");
        assert_eq!(long(a, Lang::Uk), "13 квітня 2021 р.");
        assert_eq!(month_year(a, Lang::Ru), "Апрель 2021");
        assert_eq!(time(parse("2026:01:01 00:05:09").unwrap(), true), "12:05:09 AM");
        assert_eq!(time(parse("2026:01:01 12:05:09").unwrap(), true), "12:05:09 PM");
    }
}
