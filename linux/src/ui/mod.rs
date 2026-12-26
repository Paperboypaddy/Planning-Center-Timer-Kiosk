//! The windows: the kiosk screen, and the settings that open from it.
mod control;
mod cues;
mod pages;
mod screen;
mod session;
mod setup;
mod signin;
mod widgets;

use crate::i18n::{self, tr};
use crate::{colors, host::Host, options::Options};
use adw::prelude::*;
use gtk::{
    gdk, gio,
    glib::{self, clone},
};
use screen::KioskScreen;
use serde_json::Value;
use session::Session;
use std::{
    cell::{Cell, OnceCell, RefCell},
    fs,
    path::PathBuf,
    process::ExitCode,
    rc::Rc,
    sync::Arc,
    time::Duration,
};
use widgets::{button, group, row};

pub const APP_ID: &str = "com.paperboypaddy.ServiceTimer";
const REVEAL: Duration = Duration::from_secs(6);

pub fn run(options: Options) -> ExitCode {
    glib::set_application_name("Service Timer");
    glib::set_prgname(Some(APP_ID));
    let app = adw::Application::builder().application_id(APP_ID).build();
    let kiosk: Rc<OnceCell<Rc<Kiosk>>> = Rc::default();
    let failed = Rc::new(Cell::new(false));
    app.connect_startup(clone!(#[strong] kiosk, #[strong] failed, move |app| {
        style(options.dedicated);
        let made = Kiosk::new(app, options.clone(), failed.clone());
        made.start();
        let _ = kiosk.set(made);
    }));
    // A second start of the app only brings back the screen of the first.
    app.connect_activate(clone!(#[strong] kiosk, move |_| {
        if let Some(kiosk) = kiosk.get() {
            kiosk.show_screen();
        }
    }));
    let code = app.run_with_args::<&str>(&[]);
    if let Some(host) = kiosk.get().and_then(|kiosk| kiosk.host.get()) {
        host.leave();
    }
    if failed.get() { ExitCode::FAILURE } else { code.into() }
}

fn style(dedicated: bool) {
    if dedicated {
        adw::StyleManager::default().set_color_scheme(adw::ColorScheme::PreferDark);
        // A kiosk has no desktop settings that would name a font.
        if let Some(settings) = gtk::Settings::default() {
            settings.set_gtk_font_name(Some("Inter 11"));
        }
    }
    let css = gtk::CssProvider::new();
    let color = |value: u32| format!("#{value:06x}");
    css.load_from_string(&format!(
        ".kiosk, window.screen {{ background: {background}; }}
         window.screen.fullscreen {{ padding: 0; border: none; box-shadow: none; }}
         .kiosk .controls button {{ color: {text}; background: {raised}; border: 1px solid {stroke}; min-height: 40px; padding: 4px 18px; border-radius: 12px; font-size: 15px; font-weight: 600; }}
         .kiosk .controls button:hover {{ background: {stroke}; }}
         .kiosk .controls button:focus-visible {{ outline: 3px solid {accent}; outline-offset: 2px; }}
         .kiosk .controls button.sign-in {{ color: {on_accent}; background: {accent}; border-color: {accent}; }}
         .countdown {{ font-size: 88px; font-weight: 700; font-feature-settings: \"tnum\"; }}",
        background = color(colors::BACKGROUND), text = color(colors::TEXT), raised = color(colors::SURFACE_RAISED), stroke = color(colors::STROKE),
        accent = color(colors::ACCENT), on_accent = color(colors::ON_ACCENT),
    ));
    if let Some(display) = gdk::Display::default() {
        gtk::style_context_add_provider_for_display(&display, &css, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
    }
}

struct Kiosk {
    app: adw::Application,
    options: Options,
    failed: Rc<Cell<bool>>,
    host: OnceCell<Arc<Host>>,
    session: OnceCell<Rc<Session>>,
    window: adw::ApplicationWindow,
    screen: KioskScreen,
    sign_in: gtk::Button,
    more: gtk::Box,
    /// Counts reveals, so that only the last one hides the buttons again.
    reveals: Cell<u32>,
    pointer: Cell<(f64, f64)>,
    setup: RefCell<Option<adw::Dialog>>,
    settings: RefCell<Option<adw::ApplicationWindow>>,
}

impl Kiosk {
    fn new(app: &adw::Application, options: Options, failed: Rc<Cell<bool>>) -> Rc<Self> {
        let screen = KioskScreen::new();
        let controls = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(12).halign(gtk::Align::End).valign(gtk::Align::End).margin_end(24).margin_bottom(24).css_classes(["controls"]).build();
        let sign_in = button(tr("Sign In on This Computer"), "sign-in");
        sign_in.set_visible(false);
        let more = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(12).visible(false).build();
        let settings = button(tr("Settings"), "");
        let close = button(tr("Close Screen"), "");
        close.set_visible(!options.dedicated);
        more.append(&settings);
        more.append(&close);
        // One narrow column, so that it stays beside the text of the screen.
        controls.append(&more);
        controls.append(&sign_in);
        let overlay = gtk::Overlay::builder().child(&screen).css_classes(["kiosk"]).build();
        overlay.add_overlay(&controls);
        let window = adw::ApplicationWindow::builder().application(app).title("Service Timer").default_width(1280).default_height(720).content(&overlay).css_classes(["screen"]).build();
        window.set_size_request(320, 240);

        let kiosk = Rc::new(Self {
            app: app.clone(), options, failed, host: OnceCell::new(), session: OnceCell::new(), window, screen, sign_in, more,
            reveals: Cell::new(0), pointer: Cell::new((-1.0, -1.0)), setup: RefCell::default(), settings: RefCell::default(),
        });
        kiosk.sign_in.connect_clicked(clone!(#[weak] kiosk, move |_| kiosk.show_setup()));
        settings.connect_clicked(clone!(#[weak] kiosk, move |_| kiosk.show_settings()));
        close.connect_clicked(clone!(#[weak] kiosk, move |_| kiosk.window.close()));

        let motion = gtk::EventControllerMotion::new();
        motion.connect_motion(clone!(#[weak] kiosk, move |_, x, y| {
            // GTK also reports a still pointer when something below it changes.
            let (old_x, old_y) = kiosk.pointer.replace((x, y));
            if old_x >= 0.0 && (old_x - x).abs() + (old_y - y).abs() > 2.0 {
                kiosk.reveal();
            }
        }));
        overlay.add_controller(motion);
        let tap = gtk::GestureClick::new();
        tap.connect_pressed(clone!(#[weak] kiosk, move |_, _, _, _| kiosk.reveal()));
        overlay.add_controller(tap);
        let keys = gtk::EventControllerKey::new();
        keys.connect_key_pressed(clone!(#[weak] kiosk, #[weak] settings, #[upgrade_or] glib::Propagation::Proceed, move |_, key, _, _| {
            if matches!(key, gdk::Key::Escape | gdk::Key::Menu | gdk::Key::F10) {
                kiosk.reveal();
                settings.grab_focus();
                return glib::Propagation::Stop;
            }
            glib::Propagation::Proceed
        }));
        kiosk.window.add_controller(keys);
        // The app ends with its last window. Without the kiosk screen, the
        // settings window keeps it going and can bring the screen back.
        kiosk.window.connect_close_request(clone!(#[weak] kiosk, #[upgrade_or] glib::Propagation::Proceed, move |window| {
            if kiosk.options.dedicated {
                return glib::Propagation::Stop;
            }
            if kiosk.session.get().is_none() {
                kiosk.app.quit();
                return glib::Propagation::Proceed;
            }
            window.set_visible(false);
            kiosk.show_settings();
            glib::Propagation::Stop
        }));
        kiosk
    }

    fn start(self: &Rc<Self>) {
        for (name, keys) in [("settings", "<Control>comma"), ("quit", "<Control>q")] {
            let action = gio::SimpleAction::new(name, None);
            action.connect_activate(clone!(#[weak(rename_to = kiosk)] self, move |action, _| {
                if action.name() == "settings" { kiosk.show_settings() } else if !kiosk.options.dedicated { kiosk.app.quit() }
            }));
            self.app.add_action(&action);
            self.app.set_accels_for_action(&format!("app.{name}"), &[keys]);
        }
        for signal in [2, 15] {
            glib_unix::unix_signal_add_local_once(signal, clone!(#[weak(rename_to = app)] self.app, move || app.quit()));
        }
        self.app.inhibit(Some(&self.window), gtk::ApplicationInhibitFlags::IDLE, Some(tr("Showing the service timer")));

        let kiosk = self.clone();
        glib::spawn_future_local(async move {
            let options = kiosk.options.clone();
            let started = gio::spawn_blocking(move || Host::start(&options)).await;
            let host = match started {
                Ok(Ok(host)) => host,
                failure => {
                    let reason = failure.map_or_else(|_| tr("Unexpected error.").into(), |result| result.err().map(|error| error.to_string()).unwrap_or_default());
                    eprintln!("Service Timer could not start: {reason}");
                    kiosk.failed.set(true);
                    kiosk.screen.start_with(&i18n::start_failed(tr(&reason)));
                    if kiosk.options.dedicated {
                        // Long enough to read; the service then tries again.
                        glib::timeout_future(Duration::from_secs(15)).await;
                        kiosk.app.quit();
                    }
                    return;
                }
            };
            let _ = kiosk.session.set(Session::new(host.clone(), &kiosk.options));
            let _ = kiosk.host.set(host.clone());
            loop {
                if let Some(snapshot) = host.display().await {
                    kiosk.show(snapshot);
                }
                glib::timeout_future(Duration::from_millis(750)).await;
            }
        });
    }

    fn show(&self, snapshot: Value) {
        let screen = snapshot["view"]["screen"].as_str().unwrap_or_default();
        // Without a network, only a new kiosk has a use for this: its first
        // administrator can then choose a network in the settings.
        let useful = snapshot["network"]["offline"] != true || snapshot["setupRequired"] == true;
        self.sign_in.set_visible(matches!(screen, "setup" | "signin") && useful);
        if screen == "timer"
            && let Some(setup) = self.setup.take()
        {
            setup.close();
        }
        self.screen.update(snapshot);
    }

    fn reveal(self: &Rc<Self>) {
        if self.session.get().is_none() {
            return;
        }
        self.more.set_visible(true);
        self.window.set_cursor(None);
        let turn = self.reveals.get().wrapping_add(1);
        self.reveals.set(turn);
        glib::timeout_add_local_once(REVEAL, clone!(#[weak(rename_to = kiosk)] self, move || {
            if kiosk.reveals.get() == turn {
                kiosk.more.set_visible(false);
                if kiosk.setup.borrow().is_none() {
                    kiosk.window.set_cursor_from_name(Some("none"));
                }
            }
        }));
    }

    fn monitor(&self) -> Option<gdk::Monitor> {
        let wanted = fs::read_to_string(self.options.data.join("display")).ok()?;
        monitors().into_iter().find(|monitor| monitor_name(monitor) == wanted.trim())
    }
    fn show_screen(&self) {
        if !self.options.windowed {
            match self.monitor() {
                Some(monitor) => self.window.fullscreen_on_monitor(&monitor),
                None => self.window.fullscreen(),
            }
        }
        self.window.present();
    }

    fn show_setup(self: &Rc<Self>) {
        let Some(session) = self.session.get().filter(|_| self.setup.borrow().is_none()) else { return };
        let dialog = adw::Dialog::builder().title(tr("Set up Service Timer")).content_width(460).build();
        let setup = setup::setup_view(session, Rc::new(clone!(#[weak] dialog, move || { dialog.close(); })));
        for set in [gtk::Widget::set_margin_start, gtk::Widget::set_margin_end, gtk::Widget::set_margin_bottom] {
            set(setup.upcast_ref(), 28);
        }
        let view = adw::ToolbarView::new();
        view.add_top_bar(&adw::HeaderBar::builder().show_title(false).build());
        view.set_content(Some(&setup));
        dialog.set_child(Some(&view));
        dialog.connect_closed(clone!(#[weak(rename_to = kiosk)] self, #[strong] session, move |_| {
            session.cancel_sign_in();
            kiosk.setup.take();
            kiosk.reveal();
        }));
        self.window.set_cursor(None);
        self.setup.replace(Some(dialog.clone()));
        dialog.present(Some(&self.window));
        session.poll_while(&dialog);
    }

    fn show_settings(self: &Rc<Self>) {
        let Some(session) = self.session.get() else { return };
        if let Some(window) = self.settings.borrow().as_ref() {
            return window.present();
        }
        let window = settings_window(self, session);
        window.connect_close_request(clone!(#[weak(rename_to = kiosk)] self, #[upgrade_or] glib::Propagation::Proceed, move |_| {
            kiosk.settings.take();
            if !kiosk.window.is_visible() {
                kiosk.app.quit();
            }
            glib::Propagation::Proceed
        }));
        self.settings.replace(Some(window.clone()));
        window.present();
        session.poll_while(&window);
    }

    /// What only this window knows: how the app starts and where it shows.
    fn own_settings(self: &Rc<Self>) -> Vec<adw::PreferencesGroup> {
        let mut groups = Vec::new();
        if self.options.dedicated {
            return groups;
        }
        let start = group("");
        let login = adw::SwitchRow::builder().title(tr("Open at login")).subtitle(tr("The kiosk screen appears by itself after this computer restarts.")).active(autostart().is_some_and(|file| file.exists())).build();
        login.connect_active_notify(|row| {
            if let Err(error) = set_autostart(row.is_active()) {
                row.set_subtitle(&i18n::action_failed(error));
            }
        });
        start.add(&login);
        let shown = self.window.clone();
        let screen = row(tr("Kiosk screen"), tr("Phones and TVs stay connected while this app is open."));
        let toggle = button("", "");
        let label = |visible| if visible { tr("Hide") } else { tr("Show") };
        toggle.set_label(label(shown.is_visible()));
        shown.connect_visible_notify(clone!(#[weak] toggle, move |window| toggle.set_label(label(window.is_visible()))));
        toggle.connect_clicked(clone!(#[weak(rename_to = kiosk)] self, move |_| {
            if kiosk.window.is_visible() { kiosk.window.set_visible(false) } else { kiosk.show_screen() }
        }));
        screen.add_suffix(&toggle);
        start.add(&screen);

        let monitors = monitors();
        if monitors.len() > 1 && !self.options.windowed {
            let names: Vec<_> = monitors.iter().map(monitor_name).collect();
            let current = self.monitor().map(|monitor| monitor_name(&monitor));
            let choice = adw::ComboRow::builder().title(tr("Display")).subtitle(tr("Where the kiosk screen appears"))
                .model(&gtk::StringList::new(&names.iter().map(String::as_str).collect::<Vec<_>>())).build();
            choice.set_selected(names.iter().position(|name| Some(name) == current.as_ref()).unwrap_or(0) as u32);
            choice.connect_selected_notify(clone!(#[weak(rename_to = kiosk)] self, move |choice| {
                if let Some(name) = names.get(choice.selected() as usize) {
                    let _ = fs::write(kiosk.options.data.join("display"), name);
                    kiosk.show_screen();
                }
            }));
            start.add(&choice);
        }
        groups.push(start);
        groups
    }
}

fn monitors() -> Vec<gdk::Monitor> {
    let Some(display) = gdk::Display::default() else { return Vec::new() };
    display.monitors().iter::<gdk::Monitor>().filter_map(Result::ok).collect()
}
fn monitor_name(monitor: &gdk::Monitor) -> String {
    let parts = [monitor.connector(), monitor.model()];
    parts.into_iter().flatten().map(String::from).collect::<Vec<_>>().join(" · ")
}

fn autostart() -> Option<PathBuf> {
    Some(glib::user_config_dir().join("autostart").join(format!("{APP_ID}.desktop")))
}
fn set_autostart(on: bool) -> std::io::Result<()> {
    let Some(file) = autostart() else { return Ok(()) };
    if !on {
        return match fs::remove_file(file) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        };
    }
    if let Some(folder) = file.parent() {
        fs::create_dir_all(folder)?;
    }
    fs::write(file, format!("[Desktop Entry]\nType=Application\nName=Service Timer\nExec=service-timer\nIcon={APP_ID}\nX-GNOME-Autostart-enabled=true\n"))
}

type Build = Box<dyn Fn() -> gtk::Widget>;

fn settings_window(kiosk: &Rc<Kiosk>, session: &Rc<Session>) -> adw::ApplicationWindow {
    let own = kiosk.own_settings();
    let pages: [(&str, &str, Build); 7] = [
        (tr("Timer"), "alarm-symbolic", Box::new(clone!(#[strong] session, move || pages::timer(&session)))),
        (tr("Services"), "x-office-calendar-symbolic", Box::new(clone!(#[strong] session, move || pages::services(&session)))),
        ("ProPresenter", "video-display-symbolic", Box::new(clone!(#[strong] session, move || cues::settings(&session)))),
        ("Planning Center", "network-workgroup-symbolic", Box::new(clone!(#[strong] session, move || pages::planning_center(&session)))),
        (tr("Phones and displays"), "phone-symbolic", Box::new(clone!(#[strong] session, move || pages::displays(&session)))),
        (tr("Accounts"), "system-users-symbolic", Box::new(clone!(#[strong] session, move || pages::accounts(&session)))),
        (tr("This computer"), "computer-symbolic", Box::new(clone!(#[strong] session, move || pages::device(&session, &own)))),
    ];
    let list = gtk::ListBox::builder().css_classes(["navigation-sidebar"]).build();
    let stack = gtk::Stack::new();
    for (title, icon, build) in &pages {
        let line = gtk::Box::builder().spacing(12).margin_top(10).margin_bottom(10).margin_start(4).margin_end(4).build();
        line.append(&gtk::Image::from_icon_name(icon));
        line.append(&gtk::Label::new(Some(title)));
        let row = gtk::ListBoxRow::builder().child(&line).build();
        row.update_property(&[gtk::accessible::Property::Label(title)]);
        list.append(&row);
        stack.add_named(&build(), Some(title));
    }

    let setup = adw::ToolbarView::new();
    setup.add_top_bar(&adw::HeaderBar::new());
    let first = setup::setup_view(session, Rc::new(|| {}));
    first.set_margin_top(32);
    first.set_margin_start(16);
    first.set_margin_end(16);
    setup.set_content(Some(&adw::Clamp::builder().maximum_size(420).child(&first).build()));
    stack.add_named(&setup, Some("setup"));

    let side = adw::ToolbarView::new();
    side.add_top_bar(&adw::HeaderBar::new());
    side.set_content(Some(&widgets::scroll(&list)));
    let content = adw::NavigationPage::builder().title(tr("Timer")).build();
    let lost = adw::Banner::new(tr("Reconnecting to the kiosk…"));
    let body = gtk::Box::builder().orientation(gtk::Orientation::Vertical).build();
    stack.set_vexpand(true);
    body.append(&stack);
    body.append(&lost);
    content.set_child(Some(&body));
    let split = adw::NavigationSplitView::builder().sidebar(&adw::NavigationPage::new(&side, "Service Timer")).content(&content)
        .min_sidebar_width(210.0).max_sidebar_width(240.0).build();

    let titles: Vec<_> = pages.iter().map(|(title, ..)| *title).collect();
    let show = clone!(#[weak] stack, #[weak] content, #[weak] list, #[weak] session, move || {
        let setup = session.needs_administrator.get();
        let title = list.selected_row().and_then(|row| titles.get(row.index() as usize).copied()).unwrap_or(tr("Timer"));
        stack.set_visible_child_name(if setup { "setup" } else { title });
        content.set_title(if setup { tr("Set up Service Timer") } else { title });
        list.set_sensitive(!setup);
    });
    list.connect_row_selected(clone!(#[strong] show, #[weak] split, move |_, _| {
        show();
        split.set_show_content(true);
    }));
    list.select_row(list.row_at_index(0).as_ref());
    session.watch(&lost, move |lost, session| {
        lost.set_revealed(!session.reachable.get());
        show();
    });

    let window = adw::ApplicationWindow::builder().application(&kiosk.app).title(tr("Service Timer Settings")).default_width(1040).default_height(720).content(&split).build();
    window.set_size_request(360, 360);
    if kiosk.options.dedicated {
        window.maximize();
    }
    let narrow = adw::Breakpoint::new(adw::BreakpointCondition::parse("max-width: 720sp").expect("a valid condition"));
    narrow.add_setter(&split, "collapsed", Some(&true.to_value()));
    window.add_breakpoint(narrow);
    window
}
