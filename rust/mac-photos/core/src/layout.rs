//! Where everything is, in points, as measured on macOS 27 (see the notes on measurements).
//! The window only draws what these functions say, so the geometry is tested without one.

pub const SIDEBAR: f64 = 216.;
pub const TOOLBAR: f64 = 52.;
pub const ROW: f64 = 32.;
pub const PILL: f64 = 36.;
pub const PILL_GAP: f64 = 8.;
pub const EDIT_PANEL: f64 = 270.;
pub const INSET: f64 = 16.;
pub const GAP: f64 = 16.;
pub const SQUARE_GAP: f64 = 2.;
pub const RADIUS: f64 = 5.;
/// From the last row to the count, and below it
pub const FOOTER: f64 = 96.;

/// Cells the minus and plus buttons step through
const CELLS: [f64; 7] = [48., 76., 116., 177., 260., 400., 620.];
pub const DEFAULT_ZOOM: u8 = 3;
pub const LAST_ZOOM: u8 = CELLS.len() as u8 - 1;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect { pub x: f64, pub y: f64, pub w: f64, pub h: f64 }
impl Rect {
    pub fn has(&self, x: f64, y: f64) -> bool { x >= self.x && y >= self.y && x < self.x + self.w && y < self.y + self.h }
    pub fn meets(&self, o: &Rect) -> bool { self.x < o.x + o.w && o.x < self.x + self.w && self.y < o.y + o.h && o.y < self.y + self.h }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Grid { pub columns: usize, pub cell: f64, pub gap: f64, pub inset: f64, pub count: usize }
impl Grid {
    pub fn new(width: f64, count: usize, zoom: u8, square: bool) -> Grid {
        let (gap, inset) = if square { (SQUARE_GAP, 0.) } else { (GAP, INSET) };
        let want = CELLS[zoom.min(LAST_ZOOM) as usize];
        let room = (width - inset * 2.).max(40.);
        let columns = ((room + gap) / (want + gap)).round().max(1.) as usize;
        Grid { columns, cell: (room - gap * (columns - 1) as f64) / columns as f64, gap, inset, count }
    }
    pub fn pitch(&self) -> f64 { self.cell + self.gap }
    pub fn rows(&self) -> usize { self.count.div_ceil(self.columns) }
    pub fn height(&self) -> f64 { self.inset * 2. + self.rows() as f64 * self.pitch() - if self.count > 0 { self.gap } else { 0. } + FOOTER }
    pub fn cell_at(&self, n: usize) -> Rect {
        Rect { x: self.inset + (n % self.columns) as f64 * self.pitch(), y: self.inset + (n / self.columns) as f64 * self.pitch(), w: self.cell, h: self.cell }
    }
    /// Where the picture itself is: whole in its cell, or filling it
    pub fn picture(&self, n: usize, w: u32, h: u32) -> Rect {
        let c = self.cell_at(n);
        if self.inset == 0. || w == 0 || h == 0 { c } else { fit(c, w as f64, h as f64) }
    }
    pub fn hit(&self, x: f64, y: f64) -> Option<usize> {
        let (x, y) = (x - self.inset, y - self.inset);
        if x < 0. || y < 0. { return None; }
        let (c, r) = ((x / self.pitch()) as usize, (y / self.pitch()) as usize);
        let n = r * self.columns + c;
        (c < self.columns && n < self.count && x % self.pitch() < self.cell && y % self.pitch() < self.cell).then_some(n)
    }
    /// Cells on the screen, with one row more on each side so that scrolling never shows a hole
    pub fn visible(&self, top: f64, height: f64) -> std::ops::Range<usize> {
        let first = (((top - self.inset) / self.pitch()).floor() - 1.).max(0.) as usize * self.columns;
        let last = (((top + height - self.inset) / self.pitch()).ceil() + 1.).max(0.) as usize * self.columns;
        first.min(self.count)..last.min(self.count)
    }
    /// Cells under the rubber band, whichever way it was pulled
    pub fn band(&self, x1: f64, y1: f64, x2: f64, y2: f64) -> Vec<usize> {
        let b = Rect { x: x1.min(x2), y: y1.min(y2), w: (x1 - x2).abs(), h: (y1 - y2).abs() };
        let row = |y: f64| ((y - self.inset) / self.pitch()).max(0.) as usize;
        (row(b.y) * self.columns..((row(b.y + b.h) + 1) * self.columns).min(self.count)).filter(|n| self.cell_at(*n).meets(&b)).collect()
    }
    /// Arrow keys
    pub fn step(&self, n: usize, dx: i32, dy: i32) -> usize {
        if self.count == 0 { return 0; }
        let to = n as i64 + dx as i64 + dy as i64 * self.columns as i64;
        if to < 0 { return if dy != 0 { n } else { 0 }; }
        if to >= self.count as i64 {
            // Down from the row above the last one goes to the last, which may be short
            return if dy > 0 && n / self.columns == self.rows() - 1 { n } else { self.count - 1 };
        }
        to as usize
    }
    /// The scroll that keeps one picture where it is when the cells change
    pub fn keep(&self, n: usize, screen_y: f64, height: f64) -> f64 {
        (self.cell_at(n).y - screen_y).clamp(0., (self.height() - height).max(0.))
    }
}

pub fn fit(r: Rect, w: f64, h: f64) -> Rect {
    let k = (r.w / w).min(r.h / h);
    let (w, h) = (w * k, h * k);
    Rect { x: r.x + (r.w - w) / 2., y: r.y + (r.h - h) / 2., w, h }
}

/// The pills of the toolbar for a window, from its left edge. Name, x, width; they are 36 high and 8 from the top.
pub fn toolbar(window: f64, sidebar: bool) -> Vec<(&'static str, f64, f64)> {
    let right = window - 8.;
    let search = right - PILL;
    let tools = search - PILL_GAP - 145.5;
    let filter = tools - PILL_GAP - 109.;
    let content = if sidebar { SIDEBAR } else { 0. };
    // The segments stand in the middle of what is right of the sidebar, as far as the pills let them
    let seg = (content + (window - content) / 2. - 253. / 2.).min(filter - PILL_GAP - 253.);
    vec![("toggle", if sidebar { SIDEBAR - 44. } else { 92. }, PILL), ("zoom", seg - 15. - 74., 74.), ("segments", seg, 253.), ("filter", filter, 109.), ("tools", tools, 145.5), ("search", search, PILL)]
}

#[cfg(test)]
mod tests {
    use super::*;
    fn near(a: f64, b: f64) -> bool { (a - b).abs() <= 1. }
    #[test]
    fn like_the_reference() {
        // The window of the reference: 1200 wide, 984 of it for the pictures
        let g = Grid::new(1200. - SIDEBAR, 56, DEFAULT_ZOOM, false);
        assert_eq!(g.columns, 5);
        assert!(near(g.cell, 177.6) && near(g.pitch(), 193.6));
        for (n, x, w) in toolbar(1200., true) {
            let (rx, rw) = match n { "toggle" => (172., 36.), "zoom" => (493., 74.), "segments" => (582., 253.), "filter" => (886., 110.), "tools" => (1003., 146.), _ => (1156., 36.) };
            assert!(near(x, rx) && near(w, rw), "{n}: {x} {w}, wanted {rx} {rw}");
        }
    }
    #[test]
    fn places_and_hits_agree() {
        for zoom in 0..=LAST_ZOOM { for square in [true, false] { for w in [300., 984., 2560.] {
            let g = Grid::new(w, 103, zoom, square);
            for n in 0..103 {
                let r = g.cell_at(n);
                assert_eq!(g.hit(r.x + r.w / 2., r.y + r.h / 2.), Some(n));
                assert!(r.x + r.w <= w - g.inset + 1e-6);
                assert!(g.visible(r.y, 10.).contains(&n));
            }
            assert_eq!(g.hit(-1., 5.), None);
            assert_eq!(g.hit(w / 2., g.height()), None);
            assert_eq!(g.band(0., 0., w, g.height()).len(), 103);
        } } }
        assert!(Grid::new(984., 0, 3, false).visible(0., 700.).is_empty());
    }
    #[test]
    fn keys_band_and_fit() {
        let g = Grid::new(984., 12, 3, false);
        assert_eq!((g.step(0, -1, 0), g.step(0, 1, 0), g.step(2, 0, -1), g.step(4, 0, 1), g.step(8, 0, 1), g.step(11, 0, 1)), (0, 1, 2, 9, 11, 11));
        let (a, b) = (g.cell_at(0), g.cell_at(6));
        assert_eq!(g.band(b.x + 5., b.y + 5., a.x + 5., a.y + 5.), [0, 1, 5, 6]);
        let p = g.picture(0, 4000, 2000);
        assert!(near(p.w, 177.6) && near(p.h, 88.8) && near(p.y, 16. + 44.4));
        assert_eq!(Grid::new(984., 12, 3, true).picture(0, 4000, 2000), Grid::new(984., 12, 3, true).cell_at(0));
        let big = Grid::new(984., 500, 4, false);
        let s = big.keep(200, 300., 700.);
        assert!(near(big.cell_at(200).y - s, 300.));
    }
}
