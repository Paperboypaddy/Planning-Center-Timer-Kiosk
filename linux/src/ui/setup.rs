//! First run on this computer, in the same order as the phone app: create the
//! administrator, connect Planning Center, choose a service.
use crate::i18n::tr;
use super::{
    session::Session,
    widgets::{button, confirm, row, spawn, text, window_of},
};
use adw::prelude::*;
use gtk::glib::{self, clone};
use serde_json::json;
use std::rc::Rc;

fn column() -> gtk::Box {
    gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(14).build()
}

/// The sign-in button, or how to finish while a browser is open.
pub fn planning_center_button(session: &Rc<Session>) -> gtk::Stack {
    let start = button(tr("Sign In with Planning Center"), "suggested-action");
    let waiting = gtk::Box::builder().spacing(10).valign(gtk::Align::Center).build();
    let spinner = gtk::Spinner::builder().spinning(true).build();
    let cancel = button(tr("Cancel"), "");
    waiting.append(&spinner);
    waiting.append(&gtk::Label::new(Some(tr("Finish in your browser"))));
    waiting.append(&cancel);
    let stack = gtk::Stack::builder().hhomogeneous(false).valign(gtk::Align::Center).build();
    stack.add_named(&start, Some("start"));
    stack.add_named(&waiting, Some("waiting"));
    start.connect_clicked(clone!(#[strong] session, move |button| {
        let (own, window) = (session.clone(), window_of(button));
        session.attempt(button, async move { own.connect_planning_center(window).await });
    }));
    cancel.connect_clicked(clone!(#[strong] session, move |_| session.cancel_sign_in()));
    session.watch(&stack, |stack, session| stack.set_visible_child_name(if session.signing_in.get() { "waiting" } else { "start" }));
    stack
}

/// Choosing a plan saves it and puts it on every screen.
pub fn plan_picker(session: &Rc<Session>, finished: Rc<dyn Fn()>) -> gtk::Widget {
    let list = gtk::ListBox::builder().selection_mode(gtk::SelectionMode::None).valign(gtk::Align::Start).css_classes(["boxed-list"]).build();
    let empty = adw::StatusPage::builder().icon_name("x-office-calendar-symbolic").title(tr("No upcoming plans")).css_classes(["compact"]).build();
    let failed = adw::StatusPage::builder().icon_name("dialog-warning-symbolic").title(tr("Could not load plans")).css_classes(["compact"]).build();
    let again = button(tr("Try Again"), "pill");
    again.set_halign(gtk::Align::Center);
    failed.set_child(Some(&again));
    let loading = gtk::Spinner::builder().spinning(true).width_request(32).height_request(32).halign(gtk::Align::Center).build();
    let margin = gtk::Box::builder().margin_top(6).margin_bottom(12).margin_start(6).margin_end(6).build();
    list.set_hexpand(true);
    margin.append(&list);
    let stack = gtk::Stack::builder().vexpand(true).vhomogeneous(false).build();
    stack.add_named(&loading, Some("loading"));
    let plans = super::widgets::scroll(&margin);
    plans.set_propagate_natural_height(true);
    plans.set_min_content_height(180);
    plans.set_max_content_height(340);
    stack.add_named(&plans, Some("list"));
    stack.add_named(&empty, Some("empty"));
    stack.add_named(&failed, Some("failed"));

    let load = clone!(#[strong] session, #[weak] stack, #[weak] list, #[weak] failed, move || {
        stack.set_visible_child_name("loading");
        let (session, finished) = (session.clone(), finished.clone());
        spawn(async move {
            let plans = match session.plans().await {
                Ok(plans) => plans,
                Err(message) => {
                    failed.set_description(Some(&glib::markup_escape_text(&message)));
                    stack.set_visible_child_name("failed");
                    return;
                }
            };
            list.remove_all();
            for plan in &plans {
                let detail = [plan.title.as_str(), if plan.saved { tr("Saved") } else { "" }].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" · ");
                let row = row(&plan.kind, &detail);
                row.add_suffix(&gtk::Label::new(Some(&plan.date)));
                row.set_activatable(true);
                let id = plan.id.clone();
                row.connect_activated(clone!(#[strong] session, #[strong] finished, #[weak] list, move |row| {
                    let (parent, id, finished) = (row.clone(), id.clone(), finished.clone());
                    session.with_timer(row, |own, timer| {
                        list.set_sensitive(false);
                        async move {
                            if timer.loaded() && !confirm(&parent, tr("Replace the current timer?"), tr("The service loads fresh from Planning Center."), tr("Load"), false).await {
                                list.set_sensitive(true);
                                return Ok(());
                            }
                            let done = own.use_plan(&id, &timer).await;
                            list.set_sensitive(true);
                            done.map(|()| finished())
                        }
                    });
                }));
                list.append(&row);
            }
            stack.set_visible_child_name(if plans.is_empty() { "empty" } else { "list" });
        });
    });
    load();
    again.connect_clicked(move |_| load());
    let picker = gtk::Box::builder().orientation(gtk::Orientation::Vertical).vexpand(true).build();
    picker.append(&super::pages::control_banner(session));
    picker.append(&stack);
    session.watch(&stack, |stack, session| stack.set_sensitive(session.can_load()));
    picker.upcast()
}

pub fn plan_dialog(session: &Rc<Session>, parent: &impl IsA<gtk::Widget>) {
    let dialog = adw::Dialog::builder().title(tr("Choose a service")).content_width(460).content_height(480).build();
    let view = adw::ToolbarView::new();
    view.add_top_bar(&adw::HeaderBar::new());
    let picker = plan_picker(session, Rc::new(clone!(#[weak] dialog, move || { dialog.close(); })));
    picker.set_margin_start(12);
    picker.set_margin_end(12);
    view.set_content(Some(&picker));
    dialog.set_child(Some(&view));
    dialog.present(Some(parent));
}

fn administrator(session: &Rc<Session>) -> gtk::Box {
    let column = column();
    let username = adw::EntryRow::builder().title(tr("Username")).build();
    let password = adw::PasswordEntryRow::builder().title(tr("Password (at least 8 characters)")).build();
    let confirm = adw::PasswordEntryRow::builder().title(tr("Confirm password")).build();
    let fields = adw::PreferencesGroup::new();
    for field in [username.upcast_ref::<gtk::Widget>(), password.upcast_ref(), confirm.upcast_ref()] {
        fields.add(field);
    }
    let problem = text("", "error");
    problem.set_visible(false);
    let create = button(tr("Continue"), "suggested-action");
    create.add_css_class("pill");
    create.set_halign(gtk::Align::Start);
    create.set_sensitive(false);
    column.append(&text(tr("Create the administrator"), "title-2"));
    column.append(&text(tr("This account controls the kiosk from phones and other computers. It is separate from Planning Center."), "dim-label"));
    column.append(&fields);
    column.append(&problem);
    column.append(&create);

    let ready = clone!(#[weak] username, #[weak] password, #[weak] create, move || {
        create.set_sensitive(!username.text().trim().is_empty() && !password.text().is_empty());
    });
    username.connect_changed(clone!(#[strong] ready, move |_| ready()));
    password.connect_changed(move |_| ready());
    confirm.connect_entry_activated(clone!(#[weak] create, move |_| create.emit_clicked()));
    create.connect_clicked(clone!(#[strong] session, move |create| {
        let say = |problem: &gtk::Label, message: &str| {
            problem.set_label(message);
            problem.set_visible(!message.is_empty());
        };
        if password.text() != confirm.text() {
            return say(&problem, tr("The passwords do not match."));
        }
        create.set_sensitive(false);
        let body = json!({ "username": username.text().trim(), "password": password.text().as_str() });
        spawn(clone!(#[strong] session, #[weak] create, #[weak] problem, #[weak] password, #[weak] confirm, async move {
            match session.change("auth/setup", body).await {
                Ok(_) => {
                    password.set_text("");
                    confirm.set_text("");
                    say(&problem, "");
                }
                Err(message) => {
                    say(&problem, &message);
                    create.set_sensitive(true);
                }
            }
        }));
    }));
    column
}

/// `finished` runs when the person is done or wants to stop.
pub fn setup_view(session: &Rc<Session>, finished: Rc<dyn Fn()>) -> gtk::Stack {
    let stack = gtk::Stack::builder().vhomogeneous(false).transition_type(gtk::StackTransitionType::Crossfade).build();
    let blank = gtk::Spinner::builder().spinning(true).width_request(32).height_request(32).halign(gtk::Align::Center).build();
    stack.add_named(&blank, Some("loading"));
    stack.add_named(&administrator(session), Some("administrator"));

    let connect = column();
    connect.append(&text(tr("Connect Planning Center"), "title-2"));
    connect.append(&text(tr("Sign in with your own Planning Center account in your browser. The kiosk only reads services."), "dim-label"));
    let actions = gtk::Box::builder().spacing(12).build();
    actions.append(&planning_center_button(session));
    let later = button(tr("Not Now"), "");
    later.connect_clicked(clone!(#[strong] finished, move |_| finished()));
    actions.append(&later);
    connect.append(&actions);
    stack.add_named(&connect, Some("connect"));

    session.watch(&stack, move |stack, session| {
        let step = match session.planning_center() {
            None => "loading",
            Some(_) if session.needs_administrator.get() => "administrator",
            Some(status) if !status.connected => "connect",
            Some(_) => "plans",
        };
        if step == "plans" && stack.child_by_name("plans").is_none() {
            let plans = column();
            plans.append(&text(tr("Choose a service"), "title-2"));
            let picker = plan_picker(session, finished.clone());
            plans.append(&picker);
            stack.add_named(&plans, Some("plans"));
        }
        stack.set_visible_child_name(step);
    });
    stack
}
