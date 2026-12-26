//! The settings pages, with the wording of macos/Controls/ControlView.swift.
use crate::i18n::{self, tr};
use super::{
    screen::countdown,
    session::{Outcome, Session, Timer, clock},
    setup::{plan_dialog, planning_center_button},
    widgets::{Rows, ask, button, confirm, group, icon_button, page, row, scroll, spawn, text},
};
use adw::prelude::*;
use gtk::glib::{self, clone};
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    time::{Duration, Instant},
};

/// A page with its own header bar. The window's title names it.
fn view(content: &impl IsA<gtk::Widget>, actions: &[&gtk::Button]) -> adw::ToolbarView {
    let header = adw::HeaderBar::new();
    for action in actions {
        header.pack_end(*action);
    }
    let view = adw::ToolbarView::new();
    view.add_top_bar(&header);
    view.set_content(Some(content));
    view
}

async fn load(session: Rc<Session>, timer: Rc<Timer>, parent: gtk::Widget, id: String, name: String) -> Outcome {
    if timer.loaded()
        && !confirm(&parent, tr("Replace the current timer?"), tr("The service loads fresh from Planning Center."), &i18n::load(name), false).await
    {
        return Ok(());
    }
    session.load(&id, &timer).await
}

/// A choice that also changes by itself when the kiosk does.
struct Choice {
    row: adw::ComboRow,
    values: RefCell<Vec<(String, String)>>,
    updating: Cell<bool>,
}
impl Choice {
    fn new(title: &str, chosen: impl Fn(&adw::ComboRow, &str) + 'static) -> Rc<Self> {
        let row = adw::ComboRow::builder().title(title).build();
        let choice = Rc::new(Self { row, values: RefCell::default(), updating: Cell::new(false) });
        choice.row.connect_selected_notify(clone!(#[weak] choice, move |row| {
            let value = choice.values.borrow().get(row.selected() as usize).map(|(value, _)| value.clone());
            if let Some(value) = value.filter(|_| !choice.updating.get()) {
                chosen(row, &value);
            }
        }));
        choice
    }
    fn show(&self, values: Vec<(String, String)>, current: &str) {
        self.updating.set(true);
        if *self.values.borrow() != values {
            let names: Vec<_> = values.iter().map(|(_, name)| name.as_str()).collect();
            let model = gtk::StringList::new(&names);
            self.values.replace(values);
            self.row.set_model(Some(&model));
        }
        let at = self.values.borrow().iter().position(|(value, _)| value == current);
        self.row.set_selected(at.map_or(gtk::INVALID_LIST_POSITION, |at| at as u32));
        self.updating.set(false);
    }
}

/// A switch that only reports what a person does.
fn switch(title: &str, subtitle: &str, changed: impl Fn(&adw::SwitchRow, bool) + 'static) -> (adw::SwitchRow, impl Fn(bool)) {
    let row = adw::SwitchRow::builder().title(title).subtitle(subtitle).build();
    let updating = Rc::new(Cell::new(false));
    row.connect_active_notify(clone!(#[strong] updating, move |row| {
        if !updating.get() {
            changed(row, row.is_active());
        }
    }));
    let set = clone!(#[weak] row, move |on| {
        updating.set(true);
        row.set_active(on);
        updating.set(false);
    });
    (row, set)
}

// The kiosk's own settings window is an administrator. It can release
// another device but cannot silently take over its controls.
fn change_control(session: &Rc<Session>, parent: &impl IsA<gtk::Widget>, setting: bool) {
    let Some(timer) = session.timer() else { return };
    let control = timer.control();
    let Some(body) = control.request(setting) else { return };
    let confirm_release = control.holder.filter(|_| !control.mine).map(str::to_owned);
    let (own, widget) = (session.clone(), parent.clone());
    session.attempt(parent, async move {
        let confirmed = if setting && body["action"] == "disable" {
            confirm(&widget, tr("Allow shared control?"), tr("All operators can control the timer again."), tr("Disable"), false).await
        } else if let Some(name) = confirm_release {
            confirm(&widget, tr("Release another device?"), &i18n::release_control(name), tr("Release control"), true).await
        } else {
            true
        };
        if !confirmed {
            return Ok(());
        }
        own.change_control(body).await
    });
}

pub fn control_banner(session: &Rc<Session>) -> adw::Banner {
    let banner = adw::Banner::new("");
    banner.set_use_markup(false);
    banner.connect_button_clicked(clone!(#[strong] session, move |banner| change_control(&session, banner, false)));
    session.watch(&banner, |banner, session| {
        let Some(timer) = session.timer() else { return };
        let control = timer.control();
        banner.set_revealed(control.enabled);
        if control.enabled {
            let (title, label) = control.banner();
            banner.set_title(&title);
            banner.set_button_label(Some(label));
            banner.set_sensitive(control.available());
        }
    });
    banner
}

fn control_setting(session: &Rc<Session>) -> adw::PreferencesGroup {
    let group = group(tr("Timer control"));
    let rule = row(tr("One controller at a time"), "");
    let toggle = button("", "");
    toggle.connect_clicked(clone!(#[strong] session, move |button| change_control(&session, button, true)));
    rule.add_suffix(&toggle);
    group.add(&rule);
    session.watch(&group, move |group, session| {
        let timer = session.timer();
        group.set_visible(timer.as_ref().is_some_and(|timer| timer.control().available()));
        let enabled = timer.is_some_and(|timer| timer.control().enabled);
        toggle.set_label(if enabled { tr("Disable…") } else { tr("Enable") });
        rule.set_subtitle(if enabled {
            tr("On. Choose Take control on the Timer page before loading or running a service.")
        } else {
            tr("Off. Operators can control the timer together.")
        });
    });
    group
}

// Timer

pub fn timer(session: &Rc<Session>) -> gtk::Widget {
    let empty = adw::StatusPage::builder().icon_name("alarm-symbolic").title(tr("No service loaded")).build();
    let choices = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(8).halign(gtk::Align::Center).build();
    empty.set_child(Some(&choices));
    let shown = RefCell::new(None);
    session.watch(&empty, move |empty, session| {
        choices.set_sensitive(session.can_load());
        let services = session.services();
        let names: Vec<_> = services.iter().rev().take(5).map(|service| (service.id.clone(), service.name.clone())).collect();
        if shown.borrow().as_ref() == Some(&names) {
            return;
        }
        empty.set_description(Some(if names.is_empty() { tr("Add a service from Planning Center first.") } else { tr("Choose a saved service to show it on every screen.") }));
        while let Some(child) = choices.first_child() {
            choices.remove(&child);
        }
        for (id, name) in &names {
            let choose = button(name, "pill");
            let id = id.clone();
            choose.connect_clicked(clone!(#[strong] session, move |button| {
                let id = id.clone();
                session.with_timer(button, |own, timer| async move { own.load(&id, &timer).await });
            }));
            choices.append(&choose);
        }
        shown.replace(Some(names));
    });

    let split = gtk::Paned::builder().orientation(gtk::Orientation::Horizontal).shrink_start_child(false).shrink_end_child(false).resize_end_child(false).build();
    split.set_start_child(Some(&controls(session)));
    split.set_end_child(Some(&order(session)));

    let stack = gtk::Stack::new();
    stack.add_named(&empty, Some("empty"));
    stack.add_named(&split, Some("loaded"));
    session.watch(&stack, |stack, session| {
        stack.set_visible_child_name(if session.timer().is_some_and(|timer| timer.loaded()) { "loaded" } else { "empty" });
    });
    let timer = view(&stack, &[]);
    timer.add_top_bar(&control_banner(session));
    timer.upcast()
}

fn controls(session: &Rc<Session>) -> gtk::Widget {
    let center = |label: gtk::Label, lines| {
        label.set_xalign(0.5);
        label.set_justify(gtk::Justification::Center);
        label.set_lines(lines);
        label.set_ellipsize(gtk::pango::EllipsizeMode::End);
        label
    };
    let (name, title) = (center(text("", "dim-label"), 1), center(text("", "title-2"), 2));
    let (left, status, cue) = (text("", "countdown"), center(text("", "dim-label"), 1), center(text("", "heading"), 2));
    left.set_xalign(0.5);
    left.set_wrap(false);
    cue.add_css_class("accent");
    let face = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(4).build();
    for label in [&name, &title, &left, &status, &cue] {
        face.append(label);
    }
    session.watch(&face, clone!(#[weak] name, #[weak] title, #[weak] cue, move |_, session| {
        let Some(timer) = session.timer().filter(|timer| timer.loaded()) else { return };
        name.set_label(timer.text("name"));
        title.set_label(&timer.title());
        cue.set_label(timer.cue().unwrap_or_default());
        cue.set_visible(timer.cue().is_some());
    }));
    // The countdown moves between answers from the kiosk.
    glib::timeout_add_local(Duration::from_millis(100), clone!(#[strong] session, #[weak] left, #[weak] status, #[upgrade_or] glib::ControlFlow::Break, move || {
        if let Some(timer) = session.timer().filter(|timer| timer.loaded()) {
            let remaining = timer.remaining();
            left.set_label(&countdown(remaining));
            let class = if timer.held() || remaining < 0.0 { "error" } else if remaining <= timer.warning() as f64 * 1000.0 { "warning" } else { "" };
            left.set_css_classes(&["countdown", class][..if class.is_empty() { 1 } else { 2 }]);
            status.set_label(&timer.status());
            status.set_css_classes(&[if timer.held() { "error" } else { "dim-label" }]);
        }
        glib::ControlFlow::Continue
    }));

    let transport = gtk::Box::builder().spacing(12).halign(gtk::Align::Center).build();
    let content = |icon: &str, label: &str| adw::ButtonContent::builder().icon_name(icon).label(label).build();
    let back = gtk::Button::builder().child(&content("media-skip-backward-symbolic", tr("Back"))).css_classes(["pill"]).build();
    let play = gtk::Button::builder().child(&content("media-playback-start-symbolic", tr("Start"))).css_classes(["pill", "suggested-action"]).build();
    let next = gtk::Button::builder().child(&content("media-skip-forward-symbolic", tr("Next"))).css_classes(["pill"]).build();
    for button in [&back, &play, &next] {
        transport.append(button);
    }
    let step = |by: i64| clone!(#[strong] session, move |button: &gtk::Button| {
        let at = session.timer().map_or(-1, |timer| timer.index()) + by;
        session.command(button, "jump", json!({ "index": at }));
    });
    back.connect_clicked(step(-1));
    next.connect_clicked(step(1));
    play.connect_clicked(clone!(#[strong] session, move |button| {
        let running = session.timer().is_some_and(|timer| timer.running());
        session.command(button, if running { "pause" } else { "start" }, json!({}));
    }));

    let safety = gtk::Box::builder().spacing(12).halign(gtk::Align::Center).build();
    let hold = button(tr("Emergency Hold"), "destructive-action");
    let undo = button(tr("Undo"), "");
    safety.append(&hold);
    safety.append(&undo);
    hold.connect_clicked(clone!(#[strong] session, move |button| {
        let parent = button.clone();
        session.with_timer(button, |own, timer| async move {
            if timer.held() && !confirm(&parent, tr("Release the emergency hold?"), tr("The timer stays paused."), tr("Release Hold"), false).await {
                return Ok(());
            }
            own.send_command(&timer, if timer.held() { "releaseHold" } else { "hold" }, json!({})).await
        });
    }));
    undo.connect_clicked(clone!(#[strong] session, move |button| session.command(button, "undo", json!({}))));

    let settings = group("");
    settings.add(&super::cues::control(session));
    let adjust = row(tr("Adjust this item"), "");
    let command = |label: &str, action: &'static str, arguments: Value| {
        let button = button(label, "");
        button.connect_clicked(clone!(#[strong] session, move |button| session.command(button, action, arguments.clone())));
        button
    };
    let reset = command(tr("Reset"), "reset", json!({}));
    adjust.add_suffix(&command(tr("−1 min"), "adjust", json!({ "seconds": -60 })));
    adjust.add_suffix(&command(tr("+1 min"), "adjust", json!({ "seconds": 60 })));
    adjust.add_suffix(&reset);
    settings.add(&adjust);

    let message = adw::EntryRow::builder().title(tr("Stage cue: a message for the screens")).build();
    let send = button(tr("Send"), "");
    let clear = command(tr("Clear"), "clearCue", json!({}));
    send.set_sensitive(false);
    message.add_suffix(&send);
    message.add_suffix(&clear);
    message.connect_changed(clone!(#[weak] send, move |message| send.set_sensitive(!message.text().trim().is_empty())));
    message.connect_entry_activated(clone!(#[weak] send, move |_| send.emit_clicked()));
    send.connect_clicked(clone!(#[strong] session, #[weak] message, move |button| {
        let text = message.text();
        session.with_timer(button, |own, timer| async move {
            own.send_command(&timer, "cue", json!({ "text": text.as_str() })).await?;
            if message.text() == text {
                message.set_text("");
            }
            Ok(())
        });
    }));
    settings.add(&message);

    let mode = Choice::new(tr("Countdown"), clone!(#[strong] session, move |row, value| match value.split_once('|') {
        Some(("end", time)) => session.command(row, "timingMode", json!({ "mode": "schedule", "timeId": time })),
        Some((_, time)) => session.command(row, "schedule", json!({ "timeId": time })),
        None => session.command(row, "timingMode", json!({ "mode": "duration" })),
    }));
    settings.add(&mode.row);
    let warning = Choice::new(tr("Warning color"), clone!(#[strong] session, move |row, value| {
        let show_next = session.timer().is_none_or(|timer| timer.is("showNext"));
        session.command(row, "settings", json!({ "seconds": value.parse::<i64>().unwrap_or(60), "showNext": show_next }));
    }));
    settings.add(&warning.row);
    let (show_next, set_show_next) = switch(tr("Show the next item"), "", clone!(#[strong] session, move |row, on| {
        let seconds = session.timer().map_or(60, |timer| timer.warning());
        session.command(row, "settings", json!({ "seconds": seconds, "showNext": on }));
    }));
    settings.add(&show_next);
    let (finish, last) = (row(tr("Finishes about"), ""), row(tr("Last change"), ""));
    settings.add(&finish);
    settings.add(&last);

    session.watch(&settings, clone!(#[weak] play, #[weak] back, #[weak] next, #[weak] hold, #[weak] undo, #[weak] message, #[weak] show_next, move |_, session| {
        let Some(timer) = session.timer().filter(|timer| timer.loaded()) else { return };
        let allowed = timer.control().can_operate();
        let locked = timer.held() || !allowed;
        back.set_sensitive(!locked && timer.index() > 0);
        next.set_sensitive(!locked && timer.index() < timer.count() - 1);
        play.set_sensitive(!locked);
        if let Some(content) = play.child().and_downcast::<adw::ButtonContent>() {
            content.set_label(if timer.running() { tr("Pause") } else { tr("Start") });
            content.set_icon_name(if timer.running() { "media-playback-pause-symbolic" } else { "media-playback-start-symbolic" });
        }
        hold.set_label(if timer.held() { tr("Release Hold…") } else { tr("Emergency Hold") });
        hold.set_sensitive(!timer.held() || allowed);
        undo.set_sensitive(allowed && timer.is("canUndo"));
        message.set_sensitive(allowed);
        show_next.set_sensitive(allowed);
        warning.row.set_sensitive(allowed);
        adjust.set_sensitive(!locked && !timer.anchored());
        reset.set_sensitive(timer.index() >= 0);
        clear.set_sensitive(timer.cue().is_some());
        mode.row.set_sensitive(!locked);
        let (modes, current) = countdown_modes(&timer);
        mode.show(modes, &current);
        warning.show(warnings(timer.warning()), &timer.warning().to_string());
        set_show_next(timer.is("showNext"));
        for (row, value) in [(&finish, timer.finish()), (&last, timer.last_action())] {
            row.set_visible(value.is_some());
            row.set_subtitle(&value.unwrap_or_default());
        }
    }));

    let column = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(24).margin_top(24).margin_bottom(24).margin_start(16).margin_end(16).build();
    column.append(&face);
    column.append(&transport);
    column.append(&safety);
    column.append(&settings);
    scroll(&adw::Clamp::builder().maximum_size(620).child(&column).build()).upcast()
}

fn countdown_modes(timer: &Timer) -> (Vec<(String, String)>, String) {
    let mut modes = vec![("full".to_owned(), tr("Full item length").to_owned())];
    if timer.is("canSchedule") {
        for (id, start) in timer.times() {
            let when = clock(start, true);
            modes.push((format!("end|{id}"), i18n::end_on_time(&when)));
            modes.push((format!("follow|{id}"), i18n::follow_clock(when)));
        }
    }
    let current = match timer.text("schedule") {
        "" if timer.anchored() => format!("end|{}", timer.text("planTimeId")),
        "" => "full".into(),
        time => format!("follow|{time}"),
    };
    (modes, current)
}

fn warnings(current: i64) -> Vec<(String, String)> {
    let mut seconds = vec![0, 30, 60, 120, 300, current];
    seconds.sort_unstable();
    seconds.dedup();
    seconds.into_iter().map(|seconds| (seconds.to_string(), match seconds {
        0 => tr("Off").into(),
        1 => tr("1 second left").into(),
        2..60 => i18n::seconds_left(seconds),
        _ => i18n::time_left(countdown(seconds as f64 * 1000.0)),
    })).collect()
}

fn order(session: &Rc<Session>) -> gtk::Widget {
    let list = gtk::ListBox::builder().selection_mode(gtk::SelectionMode::Single).css_classes(["navigation-sidebar"]).build();
    list.connect_row_activated(clone!(#[strong] session, move |list, row| session.command(list, "jump", json!({ "index": row.index() }))));
    let shown = RefCell::new(String::new());
    session.watch(&list, move |list, session| {
        let Some(timer) = session.timer().filter(|timer| timer.loaded()) else { return };
        let items = timer.items();
        let key = items.iter().map(|item| format!("{}\n{}\n{:?}\n", item.title, item.seconds, item.start)).collect::<String>();
        if *shown.borrow() != key {
            shown.replace(key);
            list.remove_all();
            for item in &items {
                let names = gtk::Box::builder().orientation(gtk::Orientation::Vertical).hexpand(true).valign(gtk::Align::Center).build();
                names.append(&text(&item.title, ""));
                if let Some(start) = item.start {
                    let start = text(&clock(start, false), "caption");
                    start.add_css_class("dim-label");
                    names.append(&start);
                }
                let line = gtk::Box::builder().spacing(12).margin_top(8).margin_bottom(8).build();
                line.append(&names);
                let length = if item.seconds > 0 { countdown(item.seconds as f64 * 1000.0) } else { "–".into() };
                let length = text(&length, "numeric");
                length.add_css_class("dim-label");
                line.append(&length);
                list.append(&line);
            }
        }
        list.set_sensitive(!timer.held() && timer.control().can_operate());
        let current = list.row_at_index(timer.index() as i32);
        if list.selected_row() != current {
            list.select_row(current.as_ref());
        }
    });
    let scroll = scroll(&list);
    scroll.set_size_request(250, -1);
    scroll.upcast()
}

// Services

pub fn services(session: &Rc<Session>) -> gtk::Widget {
    let list = group("");
    let empty = adw::StatusPage::builder().icon_name("x-office-calendar-symbolic").title(tr("No services yet")).description(tr("Add an upcoming plan from Planning Center.")).build();
    let stack = gtk::Stack::new();
    stack.add_named(&page(&[&list]), Some("list"));
    stack.add_named(&empty, Some("empty"));

    let add = button(tr("Add from Planning Center"), "suggested-action");
    add.connect_clicked(clone!(#[strong] session, move |button| plan_dialog(&session, button)));
    let clear = button(tr("Clear Screens"), "");
    clear.connect_clicked(clone!(#[strong] session, move |button| {
        session.with_timer(button, |own, timer| async move {
            own.change("deselect", json!({ "revision": timer.text("revision") })).await.map(drop)
        });
    }));

    let rows = Rows::new(&list);
    session.watch(&stack, clone!(#[weak] add, #[weak] clear, move |stack, session| {
        let services = session.services();
        let timer = session.timer();
        let active = timer.as_ref().filter(|timer| timer.loaded()).map(|timer| timer.text("id").to_owned());
        let allowed = session.can_load();
        add.set_sensitive(session.connected() && allowed);
        clear.set_sensitive(active.is_some() && allowed);
        stack.set_visible_child_name(if services.is_empty() { "empty" } else { "list" });
        let key = services.iter().map(|service| format!("{}\n{}\n", service.id, service.name)).collect::<String>() + &format!("{active:?} {allowed}");
        rows.show(key, || services.iter().map(|service| {
            let row = row(&service.name, if active.as_deref() == Some(&service.id) { tr("On the screens now") } else { "" });
            let open = button(tr("Load"), "");
            open.set_sensitive(allowed);
            let remove = icon_button("user-trash-symbolic", tr("Remove"), "flat");
            remove.set_sensitive(allowed || active.as_deref() != Some(&service.id));
            let own = service.clone();
            open.connect_clicked(clone!(#[strong] session, #[strong] own, move |button| {
                session.with_timer(button, |session, timer| load(session, timer, button.clone().upcast(), own.id.clone(), own.name.clone()));
            }));
            remove.connect_clicked(clone!(#[strong] session, move |button| {
                let (id, body, parent) = (own.id.clone(), i18n::remove_service(&own.name), button.clone());
                session.with_timer(button, |own, timer| async move {
                    if confirm(&parent, tr("Remove this service?"), &body, tr("Remove"), true).await {
                        own.change("services/remove", json!({ "id": id, "revision": timer.text("revision") })).await?;
                    }
                    Ok(())
                });
            }));
            row.add_suffix(&open);
            row.add_suffix(&remove);
            row.upcast()
        }).collect());
    }));
    let services = view(&stack, &[&add, &clear]);
    services.add_top_bar(&control_banner(session));
    services.upcast()
}

// Planning Center

fn show_code(session: &Rc<Session>) -> gtk::Button {
    let show = button(tr("Show Code on Screens"), "");
    show.connect_clicked(clone!(#[strong] session, move |button| {
        let own = session.clone();
        session.attempt(button, async move { own.post("pairing/showqr", json!({})).await.map(drop) });
    }));
    show
}

pub fn planning_center(session: &Rc<Session>) -> gtk::Widget {
    let connected = group("");
    let organization = row("Planning Center", tr("Connected. The kiosk renews this sign-in by itself."));
    let disconnect = button(tr("Disconnect…"), "");
    disconnect.connect_clicked(clone!(#[strong] session, move |button| {
        let (own, parent) = (session.clone(), button.clone());
        session.attempt(button, async move {
            let body = tr("Saved services stay, but no new plans load until someone signs in again.");
            if confirm(&parent, tr("Disconnect Planning Center?"), body, tr("Disconnect"), true).await {
                own.change("pco/oauth/disconnect", json!({})).await?;
            }
            Ok(())
        });
    }));
    organization.add_suffix(&disconnect);
    connected.add(&organization);

    let choices = group("");
    let here = row(tr("On this computer"), tr("Opens Planning Center in your browser. The kiosk never sees your password."));
    here.add_suffix(&planning_center_button(session));
    let phone = row(tr("On your phone"), tr("Open Service Timer on your phone and scan the code on the kiosk screen."));
    phone.add_suffix(&show_code(session));
    choices.add(&here);
    choices.add(&phone);

    let page = page(&[&connected, &choices]);
    session.watch(&page, move |_, session| {
        let status = session.planning_center().unwrap_or_default();
        organization.set_title(status.organization.as_deref().unwrap_or("Planning Center"));
        connected.set_visible(status.connected);
        choices.set_visible(!status.connected);
    });
    view(&page, &[]).upcast()
}

// Phones and displays

pub fn displays(session: &Rc<Session>) -> gtk::Widget {
    let phones = group(tr("Phones"));
    let pair = row(tr("Pair a phone"), tr("Scan the code in the Service Timer app. It shows for one minute."));
    pair.add_suffix(&show_code(session));
    phones.add(&pair);

    let list = group(tr("TV displays"));
    let add_row = row(tr("Follow this kiosk from another TV"), "");
    let add = button(tr("Add…"), "");
    add_row.add_suffix(&add);
    let codes = group("");
    codes.set_description(Some(tr("On the TV open Settings, choose Connect external kiosk and enter:")));
    codes.set_visible(false);
    let values = [tr("Address"), tr("Fingerprint"), tr("Setup code")].map(|title| {
        let row = adw::ActionRow::builder().title(title).subtitle_selectable(true).css_classes(["property", "monospace"]).build();
        codes.add(&row);
        row
    });
    let place = group("");
    place.add(&add_row);

    let rows = Rc::new(Rows::new(&list));
    let refresh = clone!(#[strong] session, #[strong] list, move || {
        let (session, rows, list) = (session.clone(), rows.clone(), list.clone());
        async move {
            let Ok(answer) = session.get("displays").await else { return };
            let displays = answer["displays"].as_array().cloned().unwrap_or_default();
            list.set_visible(!displays.is_empty());
            rows.show(answer["displays"].to_string(), || displays.iter().map(|display| {
                let row = row(display["name"].as_str().unwrap_or_default(), if display["connected"] == true { tr("Online") } else { tr("Offline") });
                let remove = button(tr("Remove"), "");
                let id = display["id"].clone();
                remove.connect_clicked(clone!(#[strong] session, move |button| {
                    let (own, id) = (session.clone(), id.clone());
                    session.attempt(button, async move { own.post("displays/revoke", json!({ "id": id })).await.map(drop) });
                }));
                row.add_suffix(&remove);
                row.upcast()
            }).collect());
        }
    });
    add.connect_clicked(clone!(#[strong] session, #[weak] codes, move |button| {
        let (own, parent, values) = (session.clone(), button.clone(), values.clone());
        session.attempt(button, async move {
            let name = adw::EntryRow::builder().title(tr("Name, for example Main auditorium")).activates_default(true).build();
            let fields = group("");
            fields.add(&name);
            if !ask(&parent, tr("Add a TV display"), "", tr("Create Code"), &fields).await {
                return Ok(());
            }
            let made = own.post("displays/enroll", json!({ "name": name.text().trim() })).await?;
            for (row, value) in values.iter().zip([made["address"].as_str().unwrap_or(tr("Connect the kiosk to the network")), made["fingerprint"].as_str().unwrap_or_default(), made["code"].as_str().unwrap_or_default()]) {
                row.set_subtitle(value);
            }
            codes.set_visible(true);
            glib::timeout_future(Duration::from_millis(made["ttl"].as_u64().unwrap_or(300_000))).await;
            codes.set_visible(false);
            Ok(())
        });
    }));

    let page = page(&[&phones, &list, &place, &codes]);
    page.connect_map(move |page| {
        let (page, refresh) = (page.downgrade(), refresh.clone());
        spawn(async move {
            while page.upgrade().is_some_and(|page| page.is_mapped()) {
                refresh().await;
                glib::timeout_future(Duration::from_secs(5)).await;
            }
        });
    });
    view(&page, &[]).upcast()
}

// Accounts

const ROLES: [&str; 3] = ["admin", "operator", "viewer"];
const ACCESS: [&str; 4] = [ROLES[0], ROLES[1], ROLES[2], "none"];

fn role_name(role: &str) -> &str {
    match role {
        "admin" => tr("Administrator"),
        "operator" => tr("Operator"),
        "viewer" => tr("Viewer"),
        "none" => tr("No access"),
        _ => role,
    }
}

struct Accounts {
    session: Rc<Session>,
    rows: Rows,
    people: glib::WeakRef<adw::PreferencesGroup>,
    people_rows: Rows,
}
impl Accounts {
    async fn refresh(self: Rc<Self>) {
        let Ok(answer) = self.session.get("operators").await else { return };
        let accounts = answer["accounts"].as_array().cloned().unwrap_or_default();
        self.rows.show(answer["accounts"].to_string(), || accounts.iter().map(|account| self.row(account).upcast()).collect());
        self.show_people(&answer);
    }
    /// Without a list, the kiosk belongs to no church yet.
    fn show_people(self: &Rc<Self>, answer: &Value) {
        let Some(group) = self.people.upgrade() else { return };
        group.set_visible(answer["people"].is_array());
        let people = answer["people"].as_array().cloned().unwrap_or_default();
        self.people_rows.show(json!([answer["newPeople"], people]).to_string(), || {
            let new = self.choice(tr("New people"), &ACCESS[1..], answer["newPeople"].as_str().unwrap_or_default(), None);
            let known = people.iter().map(|person| {
                let text = |key: &str| person[key].as_str().unwrap_or_default();
                let row = self.choice(text("name"), &ACCESS, text("role"), Some(text("id").to_owned()));
                if person["self"] == true {
                    row.set_subtitle(tr("You"));
                    row.set_sensitive(false);
                }
                row.upcast()
            });
            std::iter::once(new.upcast()).chain(known).collect()
        });
    }
    /// What one person, or somebody new, may do. A new choice applies at once.
    fn choice(self: &Rc<Self>, title: &str, roles: &'static [&'static str], current: &str, person: Option<String>) -> adw::ComboRow {
        let names: Vec<_> = roles.iter().map(|id| role_name(id)).collect();
        let row = adw::ComboRow::builder().use_markup(false).title(title).model(&gtk::StringList::new(&names)).build();
        row.set_selected(roles.iter().position(|id| *id == current).unwrap_or(0) as u32);
        row.connect_selected_notify(clone!(#[strong(rename_to = own)] self, move |row| {
            let Some(role) = roles.get(row.selected() as usize) else { return };
            let (accounts, person) = (own.clone(), person.clone());
            own.session.attempt(row, async move {
                let answer = match person {
                    Some(id) => accounts.session.post("operators/people", json!({ "id": id, "role": role })).await,
                    None => accounts.session.post("operators/new-people", json!({ "role": role })).await,
                };
                if answer.is_err() {
                    // Shows what the kiosk still has.
                    accounts.people_rows.show(String::new(), Vec::new);
                    accounts.clone().refresh().await;
                }
                accounts.show_people(&answer?);
                Ok(())
            });
        }));
        row
    }
    fn row(self: &Rc<Self>, account: &Value) -> adw::ActionRow {
        let (username, role) = (account["username"].as_str().unwrap_or_default().to_owned(), account["role"].as_str().unwrap_or_default().to_owned());
        let primary = account["primary"] == true;
        let name = role_name(&role);
        let subtitle = if primary { i18n::primary(name) } else { name.to_owned() };
        let row = row(&username, &subtitle);
        if primary {
            let change = button(tr("Change Password…"), "");
            change.connect_clicked(clone!(#[strong(rename_to = own)] self, move |button| {
                own.session.attempt(button, own.clone().change_password(button.clone()));
            }));
            row.add_suffix(&change);
            return row;
        }
        let edit = button(tr("Edit…"), "");
        let remove = button(tr("Remove"), "");
        edit.connect_clicked(clone!(#[strong(rename_to = own)] self, #[strong] username, move |button| {
            own.session.attempt(button, own.clone().edit(button.clone(), Some((username.clone(), role.clone()))));
        }));
        remove.connect_clicked(clone!(#[strong(rename_to = own)] self, move |button| {
            let (accounts, username, parent) = (own.clone(), username.clone(), button.clone());
            own.session.attempt(button, async move {
                if confirm(&parent, tr("Remove this account?"), &i18n::remove_account(&username), tr("Remove"), true).await {
                    accounts.session.post("operators/remove", json!({ "username": username })).await?;
                    accounts.refresh().await;
                }
                Ok(())
            });
        }));
        row.add_suffix(&edit);
        row.add_suffix(&remove);
        row
    }
    async fn edit(self: Rc<Self>, parent: gtk::Button, account: Option<(String, String)>) -> Outcome {
        let fields = group("");
        let username = adw::EntryRow::builder().title(tr("Username")).build();
        let role = adw::ComboRow::builder().title(tr("Role")).model(&gtk::StringList::new(&ROLES.map(role_name))).build();
        let password = adw::PasswordEntryRow::builder().activates_default(true)
            .title(if account.is_some() { tr("New password (leave empty to keep)") } else { tr("Password (at least 8 characters)") }).build();
        if account.is_none() {
            fields.add(&username);
        }
        fields.add(&role);
        fields.add(&password);
        let current = account.as_ref().map_or("operator", |(_, role)| role);
        role.set_selected(ROLES.iter().position(|id| *id == current).unwrap_or(1) as u32);
        let heading = account.as_ref().map_or(tr("Add an account"), |(name, _)| name);
        if !ask(&parent, heading, "", tr("Save"), &fields).await {
            return Ok(());
        }
        let name = account.as_ref().map_or_else(|| username.text().trim().to_owned(), |(name, _)| name.clone());
        let mut body = json!({ "username": name, "role": ROLES[role.selected().min(2) as usize] });
        if account.is_none() || !password.text().is_empty() {
            body["password"] = password.text().as_str().into();
        }
        self.session.post("operators", body).await?;
        self.refresh().await;
        Ok(())
    }
    async fn change_password(self: Rc<Self>, parent: gtk::Button) -> Outcome {
        let fields = group("");
        let entries = [tr("Current password"), tr("New password (at least 8 characters)"), tr("Confirm new password")].map(|title| {
            let entry = adw::PasswordEntryRow::builder().title(title).activates_default(true).build();
            fields.add(&entry);
            entry
        });
        if !ask(&parent, tr("Change the administrator password"), tr("Phones that use this account sign in again."), tr("Change"), &fields).await {
            return Ok(());
        }
        let [current, new, again] = entries.map(|entry| entry.text());
        if new != again {
            return Err(tr("The passwords do not match.").into());
        }
        self.session.post("operators/password", json!({ "currentPassword": current.as_str(), "newPassword": new.as_str() })).await.map(drop)
    }
}

pub fn accounts(session: &Rc<Session>) -> gtk::Widget {
    let list = group("");
    list.set_description(Some(tr("Administrators change settings, operators run the timer, and viewers only watch.")));
    let people = group(tr("Planning Center people"));
    people.set_description(Some(tr("Anyone in the kiosk's church can sign in with Planning Center. They appear here after the first time. A change applies at once.")));
    people.set_visible(false);
    let accounts = Rc::new(Accounts { session: session.clone(), rows: Rows::new(&list), people_rows: Rows::new(&people), people: people.downgrade() });
    let add = button(tr("Add an Account…"), "");
    add.connect_clicked(clone!(#[strong] accounts, move |button| {
        accounts.session.attempt(button, accounts.clone().edit(button.clone(), None));
    }));
    let page = page(&[&control_setting(session), &list, &people]);
    page.connect_map(move |_| spawn(accounts.clone().refresh()));
    view(&page, &[&add]).upcast()
}

// This computer

/// Sends changed settings, and shows the stored ones again when that fails.
fn save(session: &Rc<Session>, parent: &impl IsA<gtk::Widget>, body: Value) {
    let own = session.clone();
    session.attempt(parent, async move { own.change("settings", body).await.map(drop) });
}

/// "0 4 * * *" reads as 04:00, anything else as it is.
fn schedule_text(cron: &str) -> String {
    let fields: Vec<_> = cron.split(' ').collect();
    match fields[..] {
        [minute, hour, "*", "*", "*"] => match (minute.parse::<u8>(), hour.parse::<u8>()) {
            (Ok(minute), Ok(hour)) => format!("{hour:02}:{minute:02}"),
            _ => cron.into(),
        },
        _ => cron.into(),
    }
}

pub fn device(session: &Rc<Session>, extra: &[adw::PreferencesGroup]) -> gtk::Widget {
    let groups = [television(session), restarts(session), wifi(session), updates(session)];
    let all: Vec<_> = extra.iter().chain(&groups).collect();
    view(&page(&all), &[]).upcast()
}

fn television(session: &Rc<Session>) -> adw::PreferencesGroup {
    let group = group(tr("TV over HDMI"));
    let power = row(tr("Power"), "");
    for (label, path) in [(tr("Turn On"), "tv/on"), (tr("Turn Off"), "tv/off")] {
        let change = button(label, "");
        change.connect_clicked(clone!(#[strong] session, move |button| {
            let own = session.clone();
            session.attempt(button, async move { own.post(path, json!({})).await.map(drop) });
        }));
        power.add_suffix(&change);
    }
    group.add(&power);
    let (auto, set_auto) = switch(tr("Turn the TV on before a service"), tr("Follows the next service or rehearsal time in Planning Center."),
        clone!(#[strong] session, move |row, on| save(&session, row, json!({ "tvAutoOn": on }))));
    group.add(&auto);
    let lead = adw::SpinRow::with_range(0.0, 600.0, 5.0);
    lead.set_title(tr("Minutes before"));
    let (updating, changes) = (Rc::new(Cell::new(false)), Rc::new(Cell::new(0u32)));
    lead.connect_value_notify(clone!(#[strong] session, #[strong] updating, move |row| {
        if updating.get() {
            return;
        }
        // One request after the last step, not one for each.
        let (own, change) = (session.clone(), changes.get().wrapping_add(1));
        changes.set(change);
        spawn(clone!(#[strong] changes, #[weak] row, async move {
            glib::timeout_future(Duration::from_millis(700)).await;
            if changes.get() == change {
                save(&own, &row, json!({ "tvLeadMinutes": row.value() as i64 }));
            }
        }));
    }));
    group.add(&lead);
    let shown = Cell::new(None);
    session.watch(&group, move |group, session| {
        let state = session.state();
        group.set_visible(state["tv"]["available"] == true);
        set_auto(state["tv"]["autoOn"] == true);
        let minutes = state["tv"]["leadMinutes"].as_i64().unwrap_or(30);
        if shown.replace(Some(minutes)) != Some(minutes) {
            updating.set(true);
            lead.set_value(minutes as f64);
            updating.set(false);
        }
    });
    let own = session.clone();
    group.connect_map(move |_| {
        let (own, power) = (own.clone(), power.clone());
        spawn(async move {
            if own.state()["tv"]["available"] != true {
                return;
            }
            let status = own.get("tv/status").await.unwrap_or_default();
            power.set_subtitle(match status["power"].as_str() {
                Some("on") => tr("The TV is on"),
                Some("standby") => tr("The TV is off"),
                _ => tr("The TV does not say whether it is on"),
            });
        });
    });
    group
}

fn restarts(session: &Rc<Session>) -> adw::PreferencesGroup {
    let group = group(tr("Restart schedule"));
    group.set_description(Some(tr("A time such as 04:00 restarts every day. A cron expression with five fields works too. Leave it empty for no restarts.")));
    let entry = adw::EntryRow::builder().title(tr("Restart at")).show_apply_button(true).build();
    entry.connect_apply(clone!(#[strong] session, move |entry| {
        let text = entry.text();
        let text = text.trim();
        save(&session, entry, json!({ "rebootCron": if text.is_empty() { Value::Null } else { text.into() } }));
    }));
    group.add(&entry);
    let shown = RefCell::new(None);
    session.watch(&group, move |group, session| {
        let state = session.state();
        group.set_visible(state["reboot"]["supported"] == true);
        let cron = state["reboot"]["cron"].as_str().unwrap_or_default().to_owned();
        if shown.borrow().as_ref() != Some(&cron) {
            // Changing the text by hand is what offers the apply button.
            entry.set_show_apply_button(false);
            entry.set_text(&schedule_text(&cron));
            entry.set_show_apply_button(true);
            shown.replace(Some(cron));
        }
    });
    group
}

fn wifi(session: &Rc<Session>) -> adw::PreferencesGroup {
    let list = group("Wi-Fi");
    let current = row(tr("Not connected"), "");
    let look = button(tr("Look for Networks"), "");
    current.add_suffix(&look);
    list.add(&current);
    let rows = Rc::new(Rows::new(&list));
    session.watch(&list, |list, session| list.set_visible(session.state()["wifi"]["supported"] == true));
    let status = clone!(#[strong] session, #[strong] current, move || {
        let (own, current) = (session.clone(), current.clone());
        async move {
            let answer = own.get("wifi/status").await.unwrap_or_default();
            current.set_title(answer["connectedSsid"].as_str().unwrap_or(tr("Not connected")));
        }
    });
    list.connect_map(clone!(#[strong] status, #[strong] session, move |_| {
        if session.state()["wifi"]["supported"] == true {
            spawn(status());
        }
    }));
    look.connect_clicked(clone!(#[strong] session, move |button| {
        let (own, rows, button, status) = (session.clone(), rows.clone(), button.clone(), status.clone());
        session.attempt(&button.clone(), async move {
            button.set_sensitive(false);
            button.set_label(tr("Looking…"));
            let answer = own.get("wifi/networks").await;
            button.set_sensitive(true);
            button.set_label(tr("Look for Networks"));
            let networks = answer?["networks"].as_array().cloned().unwrap_or_default();
            rows.show(format!("{:?}", Instant::now()), || networks.iter().map(|network| {
                let ssid = network["ssid"].as_str().unwrap_or_default().to_owned();
                let secured = !matches!(network["security"].as_str(), None | Some("--" | ""));
                let strength = network["signal"].as_i64().unwrap_or(0);
                let signal = if secured { i18n::signal(strength) } else { i18n::open_network(strength) };
                let line = row(&ssid, &signal);
                if network["inUse"] == true {
                    line.add_suffix(&gtk::Image::from_icon_name("object-select-symbolic"));
                    return line.upcast();
                }
                let join = self::button(tr("Connect"), "");
                join.connect_clicked(clone!(#[strong] own, #[strong] status, move |button| {
                    let (session, ssid, parent, status) = (own.clone(), ssid.clone(), button.clone(), status.clone());
                    own.attempt(button, async move {
                        let password = adw::PasswordEntryRow::builder().title(tr("Password")).activates_default(true).build();
                        if secured {
                            let fields = group("");
                            fields.add(&password);
                            if !ask(&parent, &i18n::connect(&ssid), "", tr("Connect"), &fields).await {
                                return Ok(());
                            }
                        }
                        parent.set_sensitive(false);
                        let done = session.post("wifi/connect", json!({ "ssid": ssid, "password": password.text().as_str() })).await;
                        parent.set_sensitive(true);
                        status().await;
                        done.map(drop)
                    });
                }));
                line.add_suffix(&join);
                line.upcast()
            }).collect());
            Ok(())
        });
    }));
    list
}

fn updates(session: &Rc<Session>) -> adw::PreferencesGroup {
    let group = group(tr("Updates"));
    let version = row(tr("Version"), crate::options::VERSION);
    let action = button(tr("Check for Updates"), "");
    version.add_suffix(&action);
    group.add(&version);
    let (betas, set_betas) = switch(tr("Offer beta versions"), "", clone!(#[strong] session, move |row, on| save(&session, row, json!({ "updatePrereleases": on }))));
    group.add(&betas);
    session.watch(&group, move |_, session| set_betas(session.state()["updatePrereleases"] == true));

    // What a click does next: check, install, or show the release.
    let offer: Rc<RefCell<Option<Value>>> = Rc::default();
    action.connect_clicked(clone!(#[strong] session, #[weak] version, move |button| {
        let (own, offer, button, version) = (session.clone(), offer.clone(), button.clone(), version.clone());
        session.attempt(&button.clone(), async move {
            let found = offer.take();
            match found {
                Some(found) if found["canApplyUpdate"] == true => {
                    let latest = found["latestVersion"].as_str().unwrap_or_default().to_owned();
                    let body = tr("The kiosk screen goes away for a moment while the new version starts.");
                    if !confirm(&button, &i18n::install(&latest), body, tr("Install"), false).await {
                        offer.replace(Some(found));
                        return Ok(());
                    }
                    button.set_sensitive(false);
                    let done = install(&own, &version, &latest).await;
                    button.set_sensitive(true);
                    button.set_label(tr("Check for Updates"));
                    done
                }
                Some(found) => {
                    let url = found["releaseUrl"].as_str().unwrap_or_default().to_owned();
                    let opened = gtk::UriLauncher::new(&url).launch_future(super::widgets::window_of(&button).as_ref()).await;
                    offer.replace(Some(found));
                    opened.map_err(|_| i18n::open_url(url))
                }
                None => {
                    button.set_sensitive(false);
                    let found = own.get("update/status").await;
                    button.set_sensitive(true);
                    let found = found?;
                    if found["updateAvailable"] == true {
                        let latest = found["latestVersion"].as_str().unwrap_or_default();
                        version.set_subtitle(&i18n::update_available(crate::options::VERSION, latest));
                        button.set_label(if found["canApplyUpdate"] == true { tr("Install…") } else { tr("Show Release") });
                        offer.replace(Some(found));
                    } else {
                        version.set_subtitle(&i18n::current(crate::options::VERSION));
                    }
                    Ok(())
                }
            }
        });
    }));
    group
}

/// Follows the updater, which restarts this app at the end.
async fn install(session: &Rc<Session>, version: &adw::ActionRow, expected: &str) -> Outcome {
    session.post("update", json!({ "expectedVersion": expected })).await?;
    let start = Instant::now();
    loop {
        glib::timeout_future(Duration::from_secs(1)).await;
        let progress = session.get("update/progress").await.unwrap_or_default();
        let message = progress["message"].as_str().unwrap_or_default();
        match progress["state"].as_str() {
            Some("error") => return Err(if message.is_empty() { tr("The update did not finish.").into() } else { i18n::update_message(message) }),
            _ if start.elapsed() > Duration::from_secs(900) => return Err(tr("The update did not finish.").into()),
            _ if !message.is_empty() => version.set_subtitle(&i18n::update_message(message)),
            _ => version.set_subtitle(tr("Starting the update…")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_daily_restart_reads_as_a_time() {
        for (cron, text) in [("0 4 * * *", "04:00"), ("30 23 * * *", "23:30"), ("0 4 * * 1", "0 4 * * 1"), ("*/5 4 * * *", "*/5 4 * * *"), ("", "")] {
            assert_eq!(schedule_text(cron), text);
        }
    }

    #[test]
    fn the_current_warning_is_always_a_choice() {
        assert_eq!(warnings(60).len(), 5);
        assert_eq!(warnings(45)[2], ("45".into(), i18n::seconds_left(45)));
        assert_eq!(warnings(120)[3].1, i18n::time_left("02:00"));
        assert_eq!(warnings(1)[1].1, tr("1 second left"));
    }
}
