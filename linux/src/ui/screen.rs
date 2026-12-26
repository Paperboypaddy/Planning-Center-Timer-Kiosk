//! The kiosk screen. Wording comes from the shared host, and the sizes match
//! apple/Shared/KioskScreen.swift and the Android TV and Windows layouts.
use crate::{clock::SnapshotTime, colors};
use crate::i18n::{self, tr};
use gtk::{gdk, glib, graphene, gsk, pango, prelude::*, subclass::prelude::*};
use qrcodegen::{QrCode, QrCodeEcc};
use serde_json::Value;
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    time::Duration,
};

/// 01:05, 1:00:00, or +00:30 once time has run out.
pub fn countdown(milliseconds: f64) -> String {
    let seconds = (milliseconds / 1000.0).ceil() as i64;
    let n = seconds.abs();
    let sign = if seconds < 0 { "+" } else { "" };
    if n >= 3600 { format!("{sign}{}:{:02}:{:02}", n / 3600, n / 60 % 60, n % 60) } else { format!("{sign}{:02}:{:02}", n / 60, n % 60) }
}

/// What the screen shows at one moment. Drawn again only when it changes.
#[derive(Clone, Debug, Default, PartialEq)]
struct Picture {
    eyebrow: String,
    title: String,
    clock: Option<(String, u32)>,
    timing: bool,
    /// The kiosk code. While the kiosk has a hotspot, the code to join it comes
    /// first.
    codes: Vec<String>,
    small_codes: Vec<String>,
    message: String,
    danger: bool,
    cue: String,
    next: String,
    symbols: String,
    status: String,
}

/// Both the screen and the controls count from the host's last sample.
pub(super) fn remaining(snapshot: &Value, age: Duration) -> f64 {
    match (snapshot["deadline"].as_f64(), snapshot["now"].as_f64()) {
        (Some(deadline), Some(now)) => deadline - now - age.as_millis() as f64,
        _ => snapshot["remaining"].as_f64().unwrap_or(0.0),
    }
}

fn picture(snapshot: Option<&Value>, age: Duration, starting: &str) -> Picture {
    let Some(s) = snapshot else {
        return Picture { eyebrow: "Service Timer".into(), title: starting.into(), ..Default::default() };
    };
    let age_ms = age.as_millis() as f64;
    let view = &s["view"];
    let text = |name: &str| view[name].as_str().unwrap_or_default().to_owned();
    let screen = view["screen"].as_str().unwrap_or("ready");
    let timing = screen == "timer";
    let remaining = remaining(s, age);
    let over = timing && remaining < 0.0;
    let held = s["hold"].as_bool().unwrap_or(false);
    let danger = over || held;
    let warning = timing && remaining <= s["warning"].as_f64().unwrap_or(60.0) * 1000.0;
    let large = view["qr"] == "large";
    let codes: Vec<_> = [&s["network"]["hotspot"]["qr"], &s["locator"]].iter().filter_map(|code| code.as_str()).map(str::to_owned).collect();
    let small = view["qr"] == "small";
    let clock = if large {
        None
    } else if timing {
        Some((countdown(remaining), if danger { colors::DANGER } else if warning { colors::WARNING } else { colors::ACCENT }))
    } else {
        (screen == "ready").then(|| ("--:--".into(), colors::STROKE))
    };
    let overtime = text("overtime");
    let shows_symbols = s["symbolsTtl"].as_f64().unwrap_or(0.0) > age_ms;
    Picture {
        eyebrow: text("eyebrow"),
        title: text("title"),
        clock,
        timing,
        codes: if large { codes.clone() } else { Vec::new() },
        small_codes: if small { codes } else { Vec::new() },
        message: if over && !overtime.is_empty() { overtime } else { text("message") },
        danger,
        cue: text("cue"),
        next: text("next"),
        symbols: s["symbols"].as_str().filter(|_| shows_symbols).unwrap_or_default().into(),
        status: if age_ms > 2500.0 { i18n::reconnecting(age.as_secs()) } else { text("detail") },
    }
}

impl Picture {
    /// For a screen reader.
    fn spoken(&self) -> String {
        let clock = self.clock.as_ref().filter(|_| self.timing).map(|(clock, _)| i18n::spoken_clock(clock));
        let symbols = (!self.symbols.is_empty()).then(|| i18n::spoken_symbols(&self.symbols));
        let code = self.codes.iter().chain(&self.small_codes).next().map(|_| tr("Code to scan in Service Timer").into());
        let lines = [Some(self.eyebrow.clone()), Some(self.title.clone()), clock, Some(self.message.clone()), Some(self.cue.clone()), Some(self.next.clone()),
            symbols, code, Some(self.status.clone())];
        lines.into_iter().flatten().filter(|line| !line.is_empty()).collect::<Vec<_>>().join(". ")
    }
}

fn color(value: u32) -> gdk::RGBA {
    let part = |shift: u32| (value >> shift & 0xff) as f32 / 255.0;
    gdk::RGBA::new(part(16), part(8), part(0), 1.0)
}

/// Dark modules on white, one pixel each.
fn code_texture(text: &str) -> Option<gdk::Texture> {
    let code = QrCode::encode_text(text, QrCodeEcc::Medium).ok()?;
    let size = code.size();
    let pixels: Vec<u8> = (0..size * size).flat_map(|at| [if code.get_module(at % size, at / size) { 0 } else { 255 }; 3]).collect();
    Some(gdk::MemoryTexture::new(size, size, gdk::MemoryFormat::R8g8b8, &glib::Bytes::from_owned(pixels), size as usize * 3).upcast())
}

struct Line {
    layout: pango::Layout,
    color: gdk::RGBA,
    width: f64,
    height: f64,
}

mod imp {
    use super::*;

    #[derive(Default)]
    pub struct KioskScreen {
        pub snapshot: RefCell<Option<Value>>,
        pub received: Cell<Option<SnapshotTime>>,
        pub starting: RefCell<String>,
        pub(super) shown: RefCell<Picture>,
        textures: RefCell<HashMap<String, Option<gdk::Texture>>>,
    }

    #[glib::object_subclass]
    impl ObjectSubclass for KioskScreen {
        const NAME: &'static str = "ServiceTimerKioskScreen";
        type Type = super::KioskScreen;
        type ParentType = gtk::Widget;
        fn class_init(class: &mut Self::Class) {
            class.set_accessible_role(gtk::AccessibleRole::Img);
        }
    }
    impl ObjectImpl for KioskScreen {}
    impl WidgetImpl for KioskScreen {
        fn snapshot(&self, snapshot: &gtk::Snapshot) {
            let widget = self.obj();
            let (width, height) = (f64::from(widget.width()), f64::from(widget.height()));
            snapshot.append_color(&color(colors::BACKGROUND), &graphene::Rect::new(0.0, 0.0, width as f32, height as f32));
            self.draw(snapshot, width, height);
        }
    }

    impl KioskScreen {
        pub fn refresh(&self) {
            let age = self.received.get().map_or(Duration::ZERO, SnapshotTime::elapsed);
            let next = picture(self.snapshot.borrow().as_ref(), age, &self.starting.borrow());
            if *self.shown.borrow() != next {
                self.obj().update_property(&[gtk::accessible::Property::Label(&next.spoken())]);
                self.shown.replace(next);
                self.obj().queue_draw();
            }
        }

        /// Text of at most `lines` lines that shrinks down to `least` of its size.
        #[expect(clippy::too_many_arguments)]
        fn line(&self, text: &str, size: f64, weight: pango::Weight, paint: u32, width: f64, lines: i32, least: f64) -> Line {
            let layout = self.obj().create_pango_layout(Some(text));
            layout.set_alignment(pango::Alignment::Center);
            layout.set_wrap(pango::WrapMode::WordChar);
            layout.set_width((width * f64::from(pango::SCALE)) as i32);
            // Digits of one width, so a running clock does not shake.
            let features = pango::AttrList::new();
            features.insert(pango::AttrFontFeatures::new("tnum"));
            layout.set_attributes(Some(&features));
            let mut font = pango::FontDescription::new();
            font.set_family("Adwaita Sans, Inter, Cantarell, Ubuntu, sans-serif");
            font.set_weight(weight);
            let mut scale = 1.0;
            loop {
                font.set_absolute_size(size * scale * f64::from(pango::SCALE));
                layout.set_font_description(Some(&font));
                if layout.line_count() <= lines || scale <= least {
                    break;
                }
                scale = f64::max(least, scale - 0.04);
            }
            if layout.line_count() > lines {
                layout.set_ellipsize(pango::EllipsizeMode::End);
                layout.set_height(-lines);
            }
            let (used, height) = layout.pixel_size();
            Line { layout, color: color(paint), width: f64::from(used), height: f64::from(height) }
        }

        fn put(snapshot: &gtk::Snapshot, line: &Line, center: f64, top: f64) {
            // The layout is as wide as it may get, and centers its own lines.
            let width = f64::from(line.layout.width()) / f64::from(pango::SCALE);
            snapshot.save();
            snapshot.translate(&graphene::Point::new((center - width / 2.0) as f32, top as f32));
            snapshot.append_layout(&line.layout, &line.color);
            snapshot.restore();
        }

        fn texture(&self, text: &str) -> Option<gdk::Texture> {
            let mut textures = self.textures.borrow_mut();
            if textures.len() > 8 {
                textures.clear();
            }
            textures.entry(text.to_owned()).or_insert_with(|| code_texture(text)).clone()
        }

        /// Three pixels for each square, so that a phone can read it from near.
        fn small_side(&self, text: &str, u: f64) -> f64 {
            let modules = self.texture(text).map_or(0, |texture| texture.width());
            (f64::from(modules) * 3.0 / 0.86 / f64::from(self.obj().scale_factor())).clamp(14.0 * u, 24.0 * u)
        }

        fn code(&self, snapshot: &gtk::Snapshot, text: &str, left: f64, top: f64, side: f64) {
            let Some(texture) = self.texture(text) else { return };
            let card = graphene::Rect::new(left as f32, top as f32, side as f32, side as f32);
            snapshot.push_rounded_clip(&gsk::RoundedRect::from_rect(card, (side * 0.04) as f32));
            snapshot.append_color(&gdk::RGBA::WHITE, &card);
            // Whole pixels for each square keep the code easy to scan.
            let pixels = f64::from(self.obj().scale_factor());
            let modules = f64::from(texture.width());
            let module = f64::max((side * 0.86 * pixels / modules).floor(), 1.0) / pixels;
            let inner = module * modules;
            let at = |start: f64| ((start + (side - inner) / 2.0) * pixels).round() / pixels;
            let area = graphene::Rect::new(at(left) as f32, at(top) as f32, inner as f32, inner as f32);
            snapshot.append_scaled_texture(&texture, gsk::ScalingFilter::Nearest, &area);
            snapshot.pop();
        }

        fn draw(&self, snapshot: &gtk::Snapshot, width: f64, height: f64) {
            use pango::Weight;
            let shown = self.shown.borrow();
            let u = f64::min(height, width * 0.5625) / 100.0;
            if u < 1.0 {
                return;
            }
            let (gap, center) = (1.7 * u, width / 2.0);
            let full = width - 10.0 * u;
            let limited = |size: f64| f64::min(full, size * 32.0);
            let muted = colors::MUTED;

            let mut above = Vec::new();
            if !shown.eyebrow.is_empty() {
                above.push(self.line(&shown.eyebrow, 3.0 * u, Weight::Semibold, muted, full, 1, 0.6));
            }
            above.push(self.line(&shown.title, 6.0 * u, Weight::Semibold, colors::TEXT, full, 2, 0.6));

            let mut below = Vec::new();
            for (text, size, weight, paint, lines) in [
                (&shown.message, 3.3 * u, Weight::Semibold, if shown.danger { colors::DANGER } else { muted }, 2),
                (&shown.cue, 4.2 * u, Weight::Bold, colors::ACCENT, 3),
                (&shown.next, 3.2 * u, Weight::Medium, colors::TEXT, 1),
            ] {
                if !text.is_empty() {
                    below.push(self.line(text, size, weight, paint, limited(size), lines, 0.6));
                }
            }

            let mut bottom = Vec::new();
            if !shown.symbols.is_empty() {
                bottom.push(self.line(tr("Match on phone"), 3.0 * u, Weight::Normal, colors::TEXT, full, 1, 1.0));
                bottom.push(self.line(&shown.symbols, 5.0 * u, Weight::Normal, colors::TEXT, full, 1, 1.0));
            }
            let status = (!shown.status.is_empty()).then(|| self.line(&shown.status, 2.3 * u, Weight::Medium, muted, full, 1, 0.6));
            let small = shown.small_codes.iter().map(|text| self.small_side(text, u)).fold(0.0, f64::max);
            let row = bottom.iter().chain(&status).map(|line| line.height).fold(f64::max(5.0 * u, small), f64::max);

            let mut y = 4.5 * u;
            for line in &above {
                Self::put(snapshot, line, center, y);
                y += line.height + gap;
            }
            let floor = height - 4.5 * u - row;
            let below_height: f64 = below.iter().map(|line| line.height + gap).sum();
            let middle = (y, floor - gap - below_height);

            // The code or the clock takes whatever room is left.
            let room = f64::max(middle.1 - middle.0, 0.0);
            if !shown.codes.is_empty() {
                let count = shown.codes.len() as f64;
                let between = 6.0 * u;
                let side = (44.0 * u).min(room).min((full - between * (count - 1.0)) / count);
                let mut left = center - (side * count + between * (count - 1.0)) / 2.0;
                for text in &shown.codes {
                    self.code(snapshot, text, left, middle.0 + (room - side) / 2.0, side);
                    left += side + between;
                }
            } else if let Some((text, paint)) = &shown.clock {
                let size = if text.len() > 6 { 21.0 * u } else { 26.0 * u };
                let line = self.line(text, f64::min(size, room / 1.2), Weight::Heavy, *paint, full, 1, 0.4);
                Self::put(snapshot, &line, center, middle.0 + (room - line.height) / 2.0);
            }

            let mut y = floor - below_height;
            for line in &below {
                Self::put(snapshot, line, center, y);
                y += line.height + gap;
            }

            // Symbols, the small codes and the status share the last row.
            let space = 2.4 * u;
            let codes = shown.small_codes.len();
            let count = bottom.len() + codes + usize::from(status.is_some());
            let widths: f64 = bottom.iter().chain(&status).map(|line| line.width).sum::<f64>() + small * codes as f64;
            let mut x = center - (widths + space * count.saturating_sub(1) as f64) / 2.0;
            let place = |line: &Line, x: &mut f64| {
                Self::put(snapshot, line, *x + line.width / 2.0, floor + (row - line.height) / 2.0);
                *x += line.width + space;
            };
            for line in &bottom {
                place(line, &mut x);
            }
            for text in &shown.small_codes {
                self.code(snapshot, text, x, floor + (row - small) / 2.0, small);
                x += small + space;
            }
            if let Some(line) = &status {
                place(line, &mut x);
            }
        }
    }
}

glib::wrapper! {
    pub struct KioskScreen(ObjectSubclass<imp::KioskScreen>)
        @extends gtk::Widget,
        @implements gtk::Accessible, gtk::Buildable, gtk::ConstraintTarget;
}

impl KioskScreen {
    pub fn new() -> Self {
        let screen: Self = glib::Object::builder().property("hexpand", true).property("vexpand", true).build();
        screen.start_with(tr("Starting…"));
        let weak = screen.downgrade();
        glib::timeout_add_local(Duration::from_millis(100), move || match weak.upgrade() {
            Some(screen) => {
                screen.imp().refresh();
                glib::ControlFlow::Continue
            }
            None => glib::ControlFlow::Break,
        });
        screen
    }
    /// The title until the host answers.
    pub fn start_with(&self, message: &str) {
        self.imp().starting.replace(message.into());
        self.imp().refresh();
    }
    pub fn update(&self, snapshot: Value) {
        self.imp().received.set(Some(SnapshotTime::now()));
        self.imp().snapshot.replace(Some(snapshot));
        self.imp().refresh();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn countdowns_match_the_other_kiosks() {
        for (milliseconds, text) in [(65_000.0, "01:05"), (59_001.0, "01:00"), (3_600_000.0, "1:00:00"), (0.0, "00:00"), (-999.0, "00:00"), (-30_000.0, "+00:30"), (-3_661_000.0, "+1:01:01")] {
            assert_eq!(countdown(milliseconds), text);
        }
    }

    #[test]
    fn a_running_item_counts_between_snapshots() {
        let mut timer = json!({ "now": 1000, "deadline": 66_000, "warning": 60, "hold": false, "locator": "servicetimer://pair", "symbols": "🦊 🎩", "symbolsTtl": 3000,
            "view": { "screen": "timer", "eyebrow": "Sunday", "title": "Welcome", "message": "On time", "overtime": "Overtime", "detail": "Connected", "qr": null } });
        let at = |timer: &Value, seconds| picture(Some(timer), Duration::from_secs(seconds), "");
        assert_eq!(at(&timer, 0).clock, Some(("01:05".into(), colors::ACCENT)));
        assert_eq!(at(&timer, 0).symbols, "🦊 🎩");
        let later = at(&timer, 10);
        assert_eq!(later.clock, Some(("00:55".into(), colors::WARNING)));
        assert_eq!((later.symbols.as_str(), later.status.as_str()), ("", i18n::reconnecting(10).as_str()));
        let over = at(&timer, 70);
        assert_eq!((over.clock, over.message.as_str(), over.danger), (Some(("+00:05".into(), colors::DANGER)), "Overtime", true));
        assert!(at(&timer, 0).small_codes.is_empty());
        timer["view"]["qr"] = "small".into();
        assert_eq!(at(&timer, 0).small_codes, ["servicetimer://pair"]);
        timer["hold"] = true.into();
        assert_eq!(at(&timer, 0).clock.unwrap().1, colors::DANGER);
        assert!(at(&timer, 0).spoken().contains(&i18n::spoken_clock("01:05")));
    }

    #[test]
    fn wake_expires_symbols_but_keeps_the_held_countdown_frozen() {
        let held = json!({ "now": 1000, "deadline": null, "remaining": 16_500, "hold": true,
            "symbols": "🦊 🎩", "symbolsTtl": 3000, "view": { "screen": "timer", "message": "Stand by" } });
        let wake = picture(Some(&held), Duration::from_secs(3600), "");
        assert_eq!(wake.clock, Some(("00:17".into(), colors::DANGER)));
        assert_eq!(wake.message, "Stand by");
        assert!(wake.symbols.is_empty());
    }

    #[test]
    fn setup_shows_the_hotspot_code_beside_the_kiosk_code() {
        let mut setup = json!({ "locator": "servicetimer://pair", "view": { "screen": "setup", "title": "Set up", "qr": "large" } });
        assert_eq!(picture(Some(&setup), Duration::ZERO, "").codes, ["servicetimer://pair"]);
        setup["network"] = json!({ "hotspot": { "ssid": "x", "qr": "WIFI:T:WPA;S:x;P:y;;" } });
        assert_eq!(picture(Some(&setup), Duration::ZERO, "").codes, ["WIFI:T:WPA;S:x;P:y;;", "servicetimer://pair"]);
        setup["view"]["qr"] = "small".into();
        assert_eq!(picture(Some(&setup), Duration::ZERO, "").small_codes.len(), 2);
        assert_eq!(picture(None, Duration::ZERO, "Starting…").title, "Starting…");
    }
}
