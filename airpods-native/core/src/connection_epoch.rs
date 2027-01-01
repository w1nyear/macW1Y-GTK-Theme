use crate::freshness::Key;

#[derive(Default)]
pub struct Epoch {
    pair: Option<(String, Key)>,
    counter: u64,
}
impl Epoch {
    pub fn observe(&mut self, pair: Option<(String, Key)>) -> Option<u64> {
        if self.pair != pair {
            self.pair = pair;
            if self.pair.is_some() {
                // Never reuse a generation, even on overflow.
                self.counter = self.counter.checked_add(1).unwrap_or(0);
                if self.counter == 0 { std::process::abort(); }
            }
        }
        self.pair.as_ref().map(|_| self.counter)
    }
    pub fn contains_path(&self, path: &str) -> bool {
        self.pair.as_ref().is_some_and(|(_, k)| k.path == path || k.adapter == path)
    }
}

#[test]
fn exact_replacement_owner_and_reconnect() {
    let mut e = Epoch::default();
    let key = |n: &str| Key { path:n.into(), adapter:"adapter".into(), adapter_addr:"a".into(), device_addr:"b".into() };
    let p = |owner: &str, n: &str| Some((owner.into(), key(n)));
    assert_eq!(e.observe(p(":1.2", "A")), Some(1));
    assert_eq!(e.observe(p(":1.2", "A")), Some(1));
    assert_eq!(e.observe(p(":1.2", "B")), Some(2));
    assert_eq!(e.observe(p(":1.3", "B")), Some(3));
    assert!(e.contains_path("adapter"));
    assert!(!e.contains_path("A"));
    assert_eq!(e.observe(None), None);
    assert_eq!(e.observe(p(":1.3", "B")), Some(4));
}
