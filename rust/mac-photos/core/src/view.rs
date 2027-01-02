//! What the window shows and what its controls do, as plain data: the rows of the sidebar, the
//! sliders of Adjust, the keys, the lines of the info window. The window itself adds no rules.
use crate::edit::*;
use crate::group::Section;
use crate::i18n::{tr, Lang};
use crate::library::Library;
use crate::model::*;
use crate::{albums, date, media};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Target { Section(Section), Collections, Duplicates, AllAlbums, Album(Id), Show(Id) }
#[derive(Clone, Debug, PartialEq)]
pub enum Row {
    Header(&'static str),
    /// Name in the language of the system, depth of folders, lock at the right edge
    Item { to: Target, name: String, depth: u8, locked: bool },
}
fn named(n: &str) -> Option<(&'static str, Target)> {
    use Section::*;
    Some(match n {
        "Favorites" => ("Favorites", Target::Section(Favorites)), "Recently Saved" => ("Recently Saved", Target::Section(RecentlySaved)),
        "Map" => ("Map", Target::Section(Map)), "Videos" => ("Videos", Target::Section(Videos)), "Screenshots" => ("Screenshots", Target::Section(Screenshots)),
        "Recently Deleted" => ("Recently Deleted", Target::Section(Deleted)), "Selfies" => ("Selfies", Target::Section(Selfies)),
        "Live Photos" => ("Live Photos", Target::Section(LivePhotos)), "Imports" => ("Imports", Target::Section(Imports)),
        "Duplicates" => ("Duplicates", Target::Duplicates), "RAW" => ("RAW", Target::Section(Raw)), "Hidden" => ("Hidden", Target::Section(Hidden)),
        // People & Pets needs face recognition, which is not there yet: no row is better than an empty one
        _ => return None,
    })
}
/// In the order of macOS 27. Media types without a single item are left out, as there.
pub fn sidebar(lib: &Library, l: Lang) -> Vec<Row> {
    let s = &lib.state.settings;
    let some = |f: &dyn Fn(&Item) -> bool| lib.state.items.iter().any(|i| i.visible() && f(i));
    let row = |n: &str| named(n).map(|(k, to)| Row::Item {
        to, name: tr(k, l).into(), depth: 0, locked: s.lock_hidden && matches!(to, Target::Section(Section::Deleted | Section::Hidden)),
    });
    let mut v = vec![
        Row::Item { to: Target::Section(Section::Library), name: tr("Library", l).into(), depth: 0, locked: false },
        Row::Item { to: Target::Collections, name: tr("Collections", l).into(), depth: 0, locked: false },
    ];
    let mut part = |h: &'static str, rows: Vec<Row>| if !rows.is_empty() { v.push(Row::Header(tr(h, l))); v.extend(rows); };
    part("Pinned", s.pinned.iter().filter_map(|n| row(n)).collect());
    let mut a = vec![Row::Item { to: Target::AllAlbums, name: tr("All Albums", l).into(), depth: 0, locked: false }];
    fn tree(lib: &Library, parent: Option<Id>, depth: u8, out: &mut Vec<Row>) {
        if depth > 8 { return; }
        for x in albums::children(lib, parent) {
            out.push(Row::Item { to: Target::Album(x.id), name: x.name.clone(), depth, locked: false });
            tree(lib, Some(x.id), depth + 1, out);
        }
    }
    tree(lib, None, 0, &mut a);
    part("Albums", a);
    let media: Vec<&str> = [("Videos", some(&|i| i.kind == Kind::Video)), ("Selfies", some(&|i| i.selfie())), ("Live Photos", some(&|i| i.live.is_some())),
        ("Screenshots", some(&|i| i.screenshot)), ("RAW", some(&|i| media::is_raw(&i.path)))].iter().filter(|x| x.1).map(|x| x.0).collect();
    part("Media Types", media.into_iter().filter_map(row).collect());
    let mut u = vec!["Recently Deleted", "Duplicates", "Recently Saved", "Imports", "Map"];
    if s.show_hidden_album { u.insert(0, "Hidden"); }
    part("Utilities", u.into_iter().filter_map(row).collect());
    part("Projects", lib.state.slideshows.iter().map(|x| Row::Item { to: Target::Show(x.id), name: x.title.clone(), depth: 0, locked: false }).collect());
    v
}

// ---- Adjust

#[derive(Clone, Copy)]
pub struct Slider { pub name: &'static str, pub min: f32, pub max: f32, get: fn(&mut Edits) -> &mut f32 }
impl Slider {
    pub fn value(&self, e: &Edits) -> f32 { *(self.get)(&mut e.clone()) }
    pub fn set(&self, e: &mut Edits, v: f32) { *(self.get)(e) = v.clamp(self.min, self.max); }
    /// Double click
    pub fn reset(&self, e: &mut Edits) { *(self.get)(e) = self.start(); }
    pub fn start(&self) -> f32 { self.value(&Edits::default()) }
    /// "0.53", "-0.07", kelvins for the temperature
    pub fn text(&self, e: &Edits) -> String {
        let v = self.value(e);
        if self.name == "Temperature" { return format!("{}K", thousands((5500. * 2f32.powf(v)).round() as u32)); }
        let t = format!("{v:.2}");
        if t == "-0.00" { "0.00".into() } else { t }
    }
}
fn thousands(n: u32) -> String { if n < 1000 { n.to_string() } else { format!("{},{:03}", n / 1000, n % 1000) } }

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Part { Light, Color, Mono, RedEye, Balance, Curves, Levels, Definition, Selective, Noise, Sharpen, Vignette }
impl Part {
    pub const ALL: [Part; 12] = [Part::Light, Part::Color, Part::Mono, Part::RedEye, Part::Balance, Part::Curves, Part::Levels, Part::Definition, Part::Selective, Part::Noise, Part::Sharpen, Part::Vignette];
    pub fn name(self) -> &'static str {
        ["Light", "Color", "Black & White", "Red-Eye", "White Balance", "Curves", "Levels", "Definition", "Selective Color", "Noise Reduction", "Sharpen", "Vignette"][self as usize]
    }
    /// The first three show a strip of looks with the sliders under "Options"
    pub fn strip(self) -> bool { matches!(self, Part::Light | Part::Color | Part::Mono) }
    pub fn has_auto(self) -> bool { matches!(self, Part::Light | Part::Color | Part::Mono | Part::Balance | Part::Curves | Part::Levels) }
    /// `well` is the colour chosen in Selective Color
    pub fn sliders(self, well: usize) -> Vec<Slider> {
        macro_rules! s { ($n:expr, $a:expr, $b:expr, $($f:tt)+) => { Slider { name: $n, min: $a, max: $b, get: |e| &mut e.$($f)+ } } }
        macro_rules! wells { ($($i:literal)+) => { [$([s!("Hue", -1., 1., selective.wells[$i].hue), s!("Saturation", -1., 1., selective.wells[$i].saturation),
            s!("Luminance", -1., 1., selective.wells[$i].luminance), s!("Range", 0.05, 2., selective.wells[$i].range)]),+] } }
        match self {
            Part::Light => vec![s!("Brilliance", -1., 1., light.brilliance), s!("Exposure", -1., 1., light.exposure), s!("Highlights", -1., 1., light.highlights),
                s!("Shadows", -1., 1., light.shadows), s!("Brightness", -1., 1., light.brightness), s!("Contrast", -1., 1., light.contrast), s!("Black Point", -1., 1., light.black_point)],
            Part::Color => vec![s!("Saturation", -1., 1., color.saturation), s!("Vibrance", -1., 1., color.vibrance), s!("Cast", -1., 1., color.cast)],
            Part::Mono => vec![s!("Intensity", 0., 1., mono.intensity), s!("Neutrals", -1., 1., mono.neutrals), s!("Tone", -1., 1., mono.tone), s!("Grain", 0., 1., mono.grain)],
            Part::Balance => vec![s!("Temperature", -1., 1., balance.temperature), s!("Tint", -1., 1., balance.tint)],
            Part::Definition => vec![s!("Amount", 0., 1., definition)],
            Part::Noise => vec![s!("Amount", 0., 1., noise)],
            Part::Sharpen => vec![s!("Intensity", 0., 1., sharpen.intensity), s!("Edges", 0., 1., sharpen.edges), s!("Falloff", 0., 1., sharpen.falloff)],
            Part::Vignette => vec![s!("Strength", -1., 1., vignette.strength), s!("Radius", 0., 1., vignette.radius), s!("Falloff", 0., 1., vignette.falloff)],
            Part::Selective => wells!(0 1 2 3 4 5)[well.min(5)].to_vec(),
            Part::RedEye | Part::Curves | Part::Levels => vec![],
        }
    }
    fn plain(self, e: &Edits) -> Edits {
        let (mut e, d) = (e.clone(), Edits::default());
        match self {
            Part::Light => e.light = d.light, Part::Color => e.color = d.color, Part::Mono => e.mono = d.mono, Part::Balance => e.balance = d.balance,
            Part::Curves => e.curves = d.curves, Part::Levels => e.levels = d.levels, Part::Definition => e.definition = 0., Part::Noise => e.noise = 0.,
            Part::Selective => e.selective = d.selective, Part::Sharpen => e.sharpen = d.sharpen, Part::Vignette => e.vignette = d.vignette,
            Part::RedEye => e.spots.retain(|s| !s.red_eye),
        }
        e
    }
    /// The arrow appears once something is set
    pub fn touched(self, e: &Edits) -> bool { self.plain(e) != *e }
    pub fn reset(self, e: &mut Edits) { *e = self.plain(e); }
    pub fn auto(self, e: &mut Edits, img: &image::RgbImage) {
        match self {
            Part::Light => e.light = auto_light(img), Part::Color => e.color = auto_color(img),
            Part::Mono => e.mono = Mono { intensity: 1., tone: 0.15, ..Default::default() },
            Part::Levels => e.levels = auto_levels(img),
            Part::Curves => {
                let l = auto_light(img);
                e.curves.points[0] = vec![(l.black_point * 0.25, 0.), (0.25, 0.25 + l.shadows * 0.15), (0.5, 0.5 + l.brilliance * 0.15), (1., 1.)];
            }
            Part::Balance => {
                let n = (img.width() as u64 * img.height() as u64).max(1);
                let s = img.pixels().fold([0u64; 3], |a, p| [0, 1, 2].map(|c| a[c] + p.0[c] as u64));
                // Half the way to a grey average: a sunset should stay one
                let b = balance_for(s.map(|v| (v / n) as u8));
                e.balance = Balance { temperature: (b.temperature * 0.5).clamp(-1., 1.), tint: (b.tint * 0.5).clamp(-1., 1.), ..b };
            }
            _ => {}
        }
    }
}
/// Shapes in Crop; none is free, zero is that of the original
pub const ASPECTS: [(&str, Option<f32>); 9] = [("Original", Some(0.)), ("Freeform", None), ("Square", Some(1.)), ("16:9", Some(16. / 9.)), ("4:5", Some(0.8)),
    ("5:7", Some(5. / 7.)), ("4:3", Some(4. / 3.)), ("3:5", Some(0.6)), ("3:2", Some(1.5))];
/// Width by height for a picture, lying or standing as the buttons under the list say
pub fn aspect(n: usize, w: u32, h: u32, upright: bool) -> Option<f32> {
    let r = match ASPECTS.get(n)?.1? { 0. => w as f32 / h.max(1) as f32, r => r };
    Some(if (r < 1.) == upright { r } else { 1. / r })
}

// ---- keys

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Act {
    Years, Months, All, Open, Close, Edit, Adjust, Filters, Crop, CleanUp, Enhance, Original, RotateLeft, RotateRight, Favorite, Hide, Info, Duplicate,
    Keywords, NewAlbum, NewSmart, NewFolder, KeyPhoto, Delete, DeleteNow, Import, Export, Print, Settings, Find, Undo, Redo, SelectAll, SelectNone,
    Copy, ZoomIn, ZoomOut, FullSize, Strip, Titles, Full, Rate(u8),
}
/// GTK accelerators; Primary is Command on a Mac keyboard layout of macW1Y and Control elsewhere.
/// Keys without a modifier count only while no text field has the focus.
pub const KEYS: &[(&str, Act)] = &[
    ("<Primary>1", Act::Years), ("<Primary>2", Act::Months), ("<Primary>3", Act::All), ("space", Act::Open), ("Escape", Act::Close), ("<Primary>Up", Act::Close),
    ("Return", Act::Edit), ("a", Act::Adjust), ("f", Act::Filters), ("c", Act::Crop), ("r", Act::CleanUp), ("<Primary>e", Act::Enhance), ("m", Act::Original),
    ("<Primary>r", Act::RotateLeft), ("<Alt><Primary>r", Act::RotateRight), ("period", Act::Favorite), ("<Primary>l", Act::Hide), ("<Primary>i", Act::Info),
    ("<Primary>d", Act::Duplicate), ("<Primary>k", Act::Keywords), ("<Primary>n", Act::NewAlbum), ("<Alt><Primary>n", Act::NewSmart), ("<Shift><Primary>n", Act::NewFolder),
    ("<Shift><Primary>k", Act::KeyPhoto), ("Delete", Act::Delete), ("BackSpace", Act::Delete), ("<Primary>BackSpace", Act::DeleteNow), ("<Shift><Primary>i", Act::Import),
    ("<Shift><Primary>e", Act::Export), ("<Primary>p", Act::Print), ("<Primary>comma", Act::Settings), ("<Primary>f", Act::Find), ("<Primary>z", Act::Undo),
    ("<Shift><Primary>z", Act::Redo), ("<Primary>a", Act::SelectAll), ("<Shift><Primary>a", Act::SelectNone), ("<Primary>c", Act::Copy), ("<Primary>equal", Act::ZoomIn),
    ("<Primary>plus", Act::ZoomIn), ("<Primary>minus", Act::ZoomOut), ("z", Act::FullSize), ("<Alt>s", Act::Strip), ("<Shift><Primary>t", Act::Titles), ("<Control><Primary>f", Act::Full),
    ("0", Act::Rate(0)), ("1", Act::Rate(1)), ("2", Act::Rate(2)), ("3", Act::Rate(3)), ("4", Act::Rate(4)), ("5", Act::Rate(5)),
];

// ---- info window

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Info { pub file: String, pub date: String, pub camera: String, pub lens: String, pub size: String, pub badge: String, pub shot: Vec<String>, pub place: Option<(f64, f64)>, pub albums: Vec<String> }
fn bytes(n: u64, l: Lang) -> String {
    let (v, u) = if n >= 1_000_000_000 { (n as f64 / 1e9, ["GB", "ГБ", "ГБ"]) } else if n >= 1_000_000 { (n as f64 / 1e6, ["MB", "МБ", "МБ"]) } else { ((n as f64 / 1e3).ceil(), ["KB", "КБ", "КБ"]) };
    let s = if v < 10. && n >= 1_000_000 { trim((v * 10.).round() / 10.) } else { format!("{v:.0}") };
    format!("{} {}", if l == Lang::En { s } else { s.replace('.', ",") }, u[l as usize])
}
pub fn exposure(s: f64) -> String { if s < 0.3 { format!("1/{:.0} s", 1. / s) } else { format!("{} s", trim(s)) } }
fn trim(v: f64) -> String { let s = format!("{v:.2}"); s.trim_end_matches('0').trim_end_matches('.').into() }
pub fn clock(s: f64) -> String { let s = s.max(0.) as u64; if s >= 3600 { format!("{}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60) } else { format!("{:02}:{:02}", s / 60, s % 60) } }
pub fn info(lib: &Library, id: Id, l: Lang) -> Option<Info> {
    let i = lib.get(id)?;
    let m = &i.meta;
    let (w, h) = m.shown();
    let mp = w as f64 * h as f64 / 1e6;
    let mut size = vec![];
    if i.kind == Kind::Photo && mp >= 0.5 { size.push(format!("{} {}", if mp < 1. { trim((mp * 10.).round() / 10.) } else { mp.floor().to_string() }, if l == Lang::En { "MP" } else { "Мп" })); }
    if w > 0 { size.push(format!("{w} × {h}")); }
    size.push(bytes(i.size, l));
    if let Some(d) = m.duration.filter(|_| i.kind == Kind::Video) { size.push(clock(d)); }
    let mut shot = vec![];
    if let Some(v) = m.iso { shot.push(format!("ISO {v}")); }
    if let Some(v) = m.focal35.map(f64::from).or(m.focal) { shot.push(format!("{} mm", trim(v))); }
    if let Some(v) = m.bias { shot.push(format!("{} ev", trim(v + 0.))); }
    if let Some(v) = m.f_number { shot.push(format!("ƒ{}", trim(v))); }
    if let Some(v) = m.exposure { shot.push(exposure(v)); }
    // Many cameras write the maker into the model as well
    let camera = if m.make.is_empty() || m.camera.to_lowercase().starts_with(&m.make.to_lowercase()) { m.camera.clone() } else { format!("{} {}", m.make, m.camera) };
    let badge = match media::ext(&i.path).as_str() { "jpg" | "jpe" => "JPEG".into(), "tif" => "TIFF".into(), "heic" => "HEIF".into(), e => e.to_uppercase() };
    Some(Info { file: i.file_name(), date: format!("{}  {}", date::long(i.when(), l), date::time(i.when(), l == Lang::En)), camera, lens: m.lens.clone(), size: size.join("   "), badge, shot,
        place: m.gps, albums: albums::holding(lib, id).iter().map(|a| a.name.clone()).collect() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::picture;
    #[test]
    fn rows_of_the_sidebar() {
        let mut l = Library::default();
        l.state.next = 1;
        l.push(Item { path: "/p/a.png".into(), screenshot: true, ..Default::default() });
        let f = albums::create(&mut l, "Папка", None, AlbumKind::Folder);
        let a = albums::create(&mut l, "Море", Some(f), AlbumKind::Plain(vec![1]));
        let v = sidebar(&l, Lang::En);
        let heads: Vec<_> = v.iter().filter_map(|r| if let Row::Header(h) = r { Some(*h) } else { None }).collect();
        assert_eq!(heads, ["Pinned", "Albums", "Media Types", "Utilities"]);
        assert!(v.contains(&Row::Item { to: Target::Album(a), name: "Море".into(), depth: 1, locked: false }));
        assert!(v.contains(&Row::Item { to: Target::Section(Section::Deleted), name: "Recently Deleted".into(), depth: 0, locked: true }));
        assert!(!v.iter().any(|r| matches!(r, Row::Item { to: Target::Section(Section::Hidden | Section::Selfies), .. })));
        l.state.settings.show_hidden_album = true;
        assert!(sidebar(&l, Lang::Uk).iter().any(|r| matches!(r, Row::Item { to: Target::Section(Section::Hidden), .. })));
    }
    #[test]
    fn every_slider_does_something_and_goes_back() {
        let p = picture(60, 40, 1);
        let pale = render(&picture(60, 40, 3), &Edits { color: Color { saturation: -0.8, ..Default::default() }, ..Default::default() });
        for part in Part::ALL {
            assert!(crate::i18n::WORDS.iter().any(|w| w.0 == part.name()), "{}", part.name());
            for well in 0..if part == Part::Selective { 6 } else { 1 } { for s in part.sliders(well) {
                assert!(crate::i18n::WORDS.iter().any(|w| w.0 == s.name), "{}", s.name);
                let mut e = Edits::default();
                let first = s.start();
                s.set(&mut e, 9.);
                assert!(s.value(&e) == s.max && first <= s.max && part.touched(&e), "{}", s.name);
                // The ones that shape another slider have no picture of their own
                if !matches!(s.name, "Neutrals" | "Tone" | "Grain" | "Edges" | "Falloff" | "Radius" | "Range") && part != Part::Selective { assert_ne!(render(&p, &e), p, "{}", s.name); }
                s.reset(&mut e);
                assert!(e.is_identity());
                s.set(&mut e, s.max); part.reset(&mut e);
                assert!(e.is_identity());
            } }
            if part.has_auto() { let mut e = Edits::default(); part.auto(&mut e, &pale); assert!(part.touched(&e), "{}", part.name()); part.reset(&mut e); assert!(e.is_identity()); }
        }
        let mut e = Edits::default();
        let t = Part::Balance.sliders(0)[0];
        assert_eq!(t.text(&e), "5,500K");
        e.light.exposure = -0.071;
        assert_eq!(Part::Light.sliders(0)[1].text(&e), "-0.07");
        e.light.exposure = -0.001;
        assert_eq!(Part::Light.sliders(0)[1].text(&e), "0.00");
    }
    #[test]
    fn keys_are_not_taken_twice() {
        let mut s = std::collections::HashSet::new();
        for k in KEYS { assert!(s.insert(k.0), "{}", k.0); }
    }
    #[test]
    fn shapes() {
        assert_eq!(aspect(0, 4000, 3000, false), Some(4. / 3.));
        assert_eq!(aspect(4, 1, 1, false), Some(1.25));
        assert_eq!(aspect(3, 1, 1, true), Some(9. / 16.));
        assert_eq!((aspect(2, 9, 5, true), aspect(1, 9, 5, true)), (Some(1.), None));
    }
    #[test]
    fn info_like_the_reference() {
        let mut l = Library::default();
        l.state.next = 1;
        let meta = Meta { taken: date::parse("2024:07:11 12:42:00"), width: 8064, height: 6048, orientation: 1, make: "Apple".into(), camera: "iPhone 16 Pro".into(), iso: Some(100),
            focal35: Some(24), bias: Some(-0.8), f_number: Some(1.78), exposure: Some(1. / 60.), ..Default::default() };
        l.push(Item { path: "/p/a.heic".into(), size: 7_000_000, meta, ..Default::default() });
        let i = info(&l, 1, Lang::En).unwrap();
        assert_eq!((i.camera.as_str(), i.date.as_str(), i.badge.as_str()), ("Apple iPhone 16 Pro", "July 11, 2024  12:42:00 PM", "HEIF"));
        assert_eq!(i.size, "48 MP   8064 × 6048   7 MB");
        assert_eq!(i.shot, ["ISO 100", "24 mm", "-0.8 ev", "ƒ1.78", "1/60 s"]);
        assert_eq!((clock(17.9), clock(3725.), exposure(2.5), bytes(1500, Lang::Ru)), ("00:17".into(), "1:02:05".into(), "2.5 s".into(), "2 КБ".into()));
    }
}
