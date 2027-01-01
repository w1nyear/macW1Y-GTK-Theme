// SPDX-License-Identifier: AGPL-3.0-only
//! Exact typed stock battery readings; never substitutes history or role guesses.
const TTL_MS: u64 = 120_000;
// Tagged Bridge.qml batteryLines labels these stock slots explicitly, in order.
const LABELS: [&str; 3] = ["left", "right", "case"];
type Sample = (u8, bool, bool);

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct Battery {
    epoch: u64,
    slots: [Option<(Sample, u64)>; 3],
    // Remember the last observed state independently of visibility. Missing
    // or untrusted reports must not resurrect an earlier unchanged value.
    previous: [Option<Sample>; 3],
}

impl Battery {
    pub(crate) fn report(&mut self, epoch: u64, now: u64, reported: [bool; 3],
                         levels: [Option<u8>; 3], charging: [bool; 3], optimized: [bool; 3]) {
        if epoch == 0 { *self = Self::default(); return }
        if self.epoch != epoch { *self = Self { epoch, ..Self::default() } }
        for i in 0..3 {
            let sample = levels[i].filter(|p| reported[i] && *p <= 100 && !(charging[i] && optimized[i]))
                .map(|p| (p, charging[i], optimized[i]));
            match sample {
                None => self.slots[i] = None,
                Some(v) if self.previous[i] != Some(v) => self.slots[i] = Some((v, now)),
                Some(_) => (),
            }
            if reported[i] && sample.is_some() {
                self.previous[i] = sample;
            }
        }
    }
    pub(crate) fn invalidate(&mut self) {
        self.slots = [None; 3];
    }
    pub(crate) fn view(self, epoch: u64, now: u64) -> Vec<(String, u8, String, u32)> {
        if epoch == 0 || self.epoch != epoch { return Vec::new() }
        LABELS.iter().zip(self.slots).filter_map(|(label, entry)| {
            let ((pct, charging, optimized), receipt) = entry?;
            let age = now.checked_sub(receipt)?;
            if age >= TTL_MS { return None }
            let status = if optimized { "optimized" } else if charging { "charging" } else { "no-indicator" };
            Some(((*label).into(), pct, status.into(), age as u32))
        }).collect()
    }
}

pub(crate) fn boottime_ms() -> Option<u64> {
    #[repr(C)]
    struct Timespec { sec: std::ffi::c_long, nsec: std::ffi::c_long }
    unsafe extern "C" { fn clock_gettime(clock: i32, t: *mut Timespec) -> i32; }
    let mut t = Timespec { sec: 0, nsec: 0 };
    if unsafe { clock_gettime(7, &mut t) } != 0 || t.sec < 0 || !(0..1_000_000_000).contains(&t.nsec) { return None }
    (t.sec as u64).checked_mul(1000)?.checked_add(t.nsec as u64 / 1_000_000 + u64::from(t.nsec % 1_000_000 != 0))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn explicit_labels_and_status() {
        let mut b = Battery::default();
        b.report(4, 100, [true; 3], [Some(0), Some(76), Some(90)], [false,true,false], [false,false,true]);
        assert_eq!(b.view(4, 101), vec![("left".into(),0,"no-indicator".into(),1),
                     ("right".into(),76,"charging".into(),1), ("case".into(),90,"optimized".into(),1)]);
    }
    #[test]
    fn cannot_refresh_same_value_or_wrong_epoch() {
        let mut b = Battery::default();
        let row = [Some(76), None, None];
        b.report(7,100,[true; 3],row,[false; 3],[false; 3]);
        b.report(7,120_099,[true; 3],row,[false; 3],[false; 3]);
        assert!(b.view(7,120_100).is_empty());
        assert!(b.view(7,99).is_empty());
        assert!(b.view(8,101).is_empty());
        b.report(8,110,[true; 3],row,[false; 3],[false; 3]);
        assert_eq!(b.view(8,111).len(),1);
    }
    #[test]
    fn partial_or_ambiguous_clears_and_real_change_restores() {
        let mut b = Battery::default();
        let row = [Some(66),Some(77),Some(88)];
        b.report(1,100,[true; 3],row,[false; 3],[false; 3]);
        b.report(1,110,[true,false,true],row,[true,false,false],[true,false,false]);
        assert_eq!(b.view(1,111),vec![("case".into(),88,"no-indicator".into(),11)]);
        b.invalidate();
        b.report(1,120,[true; 3],[Some(66),Some(255),Some(89)],[false; 3],[false; 3]);
        assert_eq!(b.view(1,121),vec![("case".into(),89,"no-indicator".into(),1)]);
    }
}
