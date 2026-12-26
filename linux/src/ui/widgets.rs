//! Small pieces that every page uses.
use crate::i18n::tr;
use adw::prelude::*;
use gtk::glib;
use std::cell::RefCell;

pub fn button(label: &str, class: &str) -> gtk::Button {
    let button = gtk::Button::builder().label(label).valign(gtk::Align::Center).build();
    if !class.is_empty() {
        button.add_css_class(class);
    }
    button
}

pub fn icon_button(icon: &str, label: &str, class: &str) -> gtk::Button {
    let button = gtk::Button::builder().icon_name(icon).tooltip_text(label).valign(gtk::Align::Center).build();
    button.update_property(&[gtk::accessible::Property::Label(label)]);
    if !class.is_empty() {
        button.add_css_class(class);
    }
    button
}

/// Names come from people, so a row never reads them as markup.
pub fn row(title: &str, subtitle: &str) -> adw::ActionRow {
    adw::ActionRow::builder().use_markup(false).title(title).subtitle(subtitle).subtitle_lines(3).build()
}

pub fn group(title: &str) -> adw::PreferencesGroup {
    adw::PreferencesGroup::builder().title(title).build()
}

pub fn text(label: &str, class: &str) -> gtk::Label {
    let label = gtk::Label::builder().label(label).wrap(true).xalign(0.0).build();
    if !class.is_empty() {
        label.add_css_class(class);
    }
    label
}

/// A scrolling column of groups.
pub fn page(groups: &[&adw::PreferencesGroup]) -> gtk::ScrolledWindow {
    let column = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(24).margin_top(24).margin_bottom(24).margin_start(16).margin_end(16).build();
    for group in groups {
        column.append(*group);
    }
    scroll(&adw::Clamp::builder().maximum_size(640).child(&column).build())
}

pub fn scroll(child: &impl IsA<gtk::Widget>) -> gtk::ScrolledWindow {
    gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).vexpand(true).child(child).build()
}

/// Asks before something that is hard to undo. True for the named action.
pub async fn confirm(parent: &impl IsA<gtk::Widget>, heading: &str, body: &str, action: &str, destructive: bool) -> bool {
    let dialog = adw::AlertDialog::new(Some(heading), Some(body));
    dialog.add_responses(&[("cancel", tr("Cancel")), ("go", action)]);
    dialog.set_response_appearance("go", if destructive { adw::ResponseAppearance::Destructive } else { adw::ResponseAppearance::Suggested });
    dialog.set_close_response("cancel");
    dialog.choose_future(Some(parent)).await == "go"
}

/// A question with some fields. False when the person cancelled.
pub async fn ask(parent: &impl IsA<gtk::Widget>, heading: &str, body: &str, action: &str, fields: &adw::PreferencesGroup) -> bool {
    let dialog = adw::AlertDialog::new(Some(heading), Some(body).filter(|body| !body.is_empty()));
    dialog.set_extra_child(Some(fields));
    dialog.add_responses(&[("cancel", tr("Cancel")), ("go", action)]);
    dialog.set_response_appearance("go", adw::ResponseAppearance::Suggested);
    dialog.set_default_response(Some("go"));
    dialog.set_close_response("cancel");
    dialog.choose_future(Some(parent)).await == "go"
}

/// Rows of a group that change as a whole. The buttons in them often lead back
/// here, so nothing is kept alive from this side.
pub struct Rows {
    group: glib::WeakRef<adw::PreferencesGroup>,
    rows: RefCell<Vec<glib::WeakRef<gtk::Widget>>>,
    key: RefCell<String>,
}

impl Rows {
    pub fn new(group: &adw::PreferencesGroup) -> Self {
        Self { group: group.downgrade(), rows: RefCell::default(), key: RefCell::default() }
    }
    /// Builds the rows again only when the key is new, which keeps the focus.
    pub fn show(&self, key: String, build: impl FnOnce() -> Vec<gtk::Widget>) {
        let Some(group) = self.group.upgrade().filter(|_| *self.key.borrow() != key) else { return };
        self.key.replace(key);
        for old in self.rows.take() {
            if let Some(old) = old.upgrade() {
                group.remove(&old);
            }
        }
        let rows = build();
        for row in &rows {
            group.add(row);
        }
        self.rows.replace(rows.iter().map(|row| row.downgrade()).collect());
    }
}

pub fn window_of(widget: &impl IsA<gtk::Widget>) -> Option<gtk::Window> {
    widget.root().and_downcast()
}

/// Runs work that only this widget needs.
pub fn spawn(work: impl Future<Output = ()> + 'static) {
    glib::spawn_future_local(work);
}
