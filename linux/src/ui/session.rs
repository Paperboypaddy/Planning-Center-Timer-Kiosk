//! What the settings window and the setup dialog know about the kiosk, and the
//! requests they make. The Linux twin of macos/Controls/KioskSession.swift.
use super::signin::SignIn;
use crate::{host::Host, options::Options};
use adw::prelude::*;
use gtk::glib;
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    sync::Arc,
    time::{Duration, Instant},
};

pub type Outcome<T = ()> = Result<T, String>;

/// The time of day the way this computer writes it.
pub fn clock(milliseconds: f64, weekday: bool) -> String {
    let Some(time) = glib::DateTime::from_unix_local((milliseconds / 1000.0) as i64).ok() else { return String::new() };
    let twelve = time.format("%p").is_ok_and(|text| !text.is_empty());
    let format = format!("{}{}", if weekday { "%a " } else { "" }, if twelve { "%-I:%M %p" } else { "%H:%M" });
    time.format(&format).map(Into::into).unwrap_or_default()
}

pub struct Item {
    pub title: String,
    pub seconds: i64,
    pub start: Option<f64>,
}

pub struct Timer {
    json: Value,
    read: Instant,
}

impl Timer {
    fn new(json: Value) -> Self {
        Self { json, read: Instant::now() }
    }
    pub fn text(&self, name: &str) -> &str {
        self.json[name].as_str().unwrap_or_default()
    }
    pub fn is(&self, name: &str) -> bool {
        self.json[name].as_bool().unwrap_or(false)
    }
    fn items_json(&self) -> &[Value] {
        self.json["items"].as_array().map_or(&[], Vec::as_slice)
    }
    pub fn items(&self) -> Vec<Item> {
        let items = self.items_json().iter().enumerate();
        items.map(|(at, item)| Item {
            title: item["title"].as_str().unwrap_or("Untitled item").into(),
            seconds: item["seconds"].as_i64().unwrap_or(0),
            start: self.json["starts"][at].as_f64(),
        }).collect()
    }
    /// The id and the start of each service time, in milliseconds.
    pub fn times(&self) -> Vec<(String, f64)> {
        let times = self.json["times"].as_array().into_iter().flatten();
        times.filter_map(|time| {
            let start = glib::DateTime::from_iso8601(time["startsAt"].as_str()?, None).ok()?;
            Some((time["id"].as_str()?.to_owned(), start.to_unix() as f64 * 1000.0))
        }).collect()
    }
    pub fn count(&self) -> i64 {
        self.items_json().len() as i64
    }
    pub fn loaded(&self) -> bool {
        self.count() > 0
    }
    pub fn index(&self) -> i64 {
        self.json["index"].as_i64().unwrap_or(-1)
    }
    pub fn warning(&self) -> i64 {
        self.json["warning"].as_i64().unwrap_or(60)
    }
    pub fn held(&self) -> bool {
        self.json["hold"].is_object()
    }
    pub fn running(&self) -> bool {
        self.json["deadline"].is_number()
    }
    pub fn anchored(&self) -> bool {
        self.text("timingMode") == "schedule"
    }
    pub fn cue(&self) -> Option<&str> {
        self.json["cue"]["text"].as_str()
    }
    pub fn title(&self) -> String {
        let items = self.items_json();
        let current = usize::try_from(self.index()).ok().and_then(|at| items.get(at));
        match (current, items.first()) {
            (Some(item), _) => item["title"].as_str().unwrap_or("Untitled item").into(),
            (None, Some(first)) if first["pre"] == true => "Pre-service starts in".into(),
            (None, Some(_)) => "Service starts in".into(),
            _ => String::new(),
        }
    }
    pub fn remaining(&self) -> f64 {
        match (self.json["deadline"].as_f64(), self.json["now"].as_f64()) {
            (Some(deadline), Some(now)) => deadline - now - self.read.elapsed().as_secs_f64() * 1000.0,
            _ => self.json["remaining"].as_f64().unwrap_or(0.0),
        }
    }
    pub fn status(&self) -> String {
        if self.held() {
            return "Emergency hold · Stand by".into();
        }
        let parts = [(!self.running()).then_some("Paused"), (self.remaining() < 0.0).then_some("Overtime")];
        parts.into_iter().flatten().collect::<Vec<_>>().join(" · ")
    }
    pub fn finish(&self) -> Option<String> {
        let (variance, finish) = (self.json["variance"]["varianceMs"].as_f64()?, self.json["variance"]["predictedFinishAt"].as_f64()?);
        let word = if variance > 0.0 { "behind" } else { "ahead" };
        Some(format!("{} · {} {word}", clock(finish, false), super::screen::countdown(variance.abs())))
    }
    pub fn last_action(&self) -> Option<String> {
        let last = &self.json["lastAction"];
        Some(format!("{}, {}", last["actor"]["username"].as_str()?, clock(last["at"].as_f64()?, false)))
    }
}

#[derive(Clone)]
pub struct Service {
    pub id: String,
    pub name: String,
    pub plan: String,
}

#[derive(Clone)]
pub struct Plan {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub date: String,
    pub saved: bool,
}

#[derive(Clone, Default)]
pub struct PlanningCenter {
    pub connected: bool,
    pub organization: Option<String>,
}

type Watcher = Box<dyn Fn(&Rc<Session>) -> bool>;

pub struct Session {
    host: Arc<Host>,
    pub options: Options,
    timer: RefCell<Option<Rc<Timer>>>,
    /// Services and what this computer can do, from /api/state.
    state: RefCell<Rc<Value>>,
    planning_center: RefCell<Option<PlanningCenter>>,
    pub needs_administrator: Cell<bool>,
    pub reachable: Cell<bool>,
    pub signing_in: Cell<bool>,
    busy: Cell<bool>,
    sign_in: SignIn,
    watchers: RefCell<Vec<Watcher>>,
}

impl Session {
    pub fn new(host: Arc<Host>, options: Options) -> Rc<Self> {
        let sign_in = SignIn::new(options.dedicated, options.qa.planning_center);
        Rc::new(Self {
            host,
            options,
            timer: RefCell::default(),
            state: RefCell::default(),
            planning_center: RefCell::default(),
            needs_administrator: Cell::new(false),
            reachable: Cell::new(true),
            signing_in: Cell::new(false),
            busy: Cell::new(false),
            sign_in,
            watchers: RefCell::default(),
        })
    }

    pub fn timer(&self) -> Option<Rc<Timer>> {
        self.timer.borrow().clone()
    }
    pub fn state(&self) -> Rc<Value> {
        self.state.borrow().clone()
    }
    pub fn planning_center(&self) -> Option<PlanningCenter> {
        self.planning_center.borrow().clone()
    }
    pub fn connected(&self) -> bool {
        self.planning_center.borrow().as_ref().is_some_and(|status| status.connected)
    }
    pub fn services(&self) -> Vec<Service> {
        let text = |value: &Value| value.as_str().unwrap_or_default().to_owned();
        self.state()["services"].as_array().into_iter().flatten().map(|service| Service {
            id: text(&service["id"]),
            name: text(&service["name"]),
            plan: text(&service["serviceId"]),
        }).collect()
    }

    /// Calls `update` now and after every change, until the widget is gone.
    pub fn watch<W: IsA<gtk::Widget>>(self: &Rc<Self>, widget: &W, update: impl Fn(&W, &Rc<Self>) + 'static) {
        update(widget, self);
        let weak = widget.downgrade();
        self.watchers.borrow_mut().push(Box::new(move |session| weak.upgrade().inspect(|widget| update(widget, session)).is_some()));
    }
    fn changed(self: &Rc<Self>) {
        let mut watchers = self.watchers.take();
        watchers.retain(|watcher| watcher(self));
        // A page that opened during the update added its own.
        let mut added = self.watchers.borrow_mut();
        watchers.append(&mut added);
        *added = watchers;
    }

    pub async fn get(&self, path: &str) -> Outcome<Value> {
        self.host.local("GET", path, None).await.map_err(|refusal| refusal.message)
    }
    pub async fn post(&self, path: &str, body: Value) -> Outcome<Value> {
        self.host.local("POST", path, Some(body)).await.map_err(|refusal| refusal.message)
    }

    /// Keeps everything current while the widget is on the screen.
    pub fn poll_while(self: &Rc<Self>, widget: &impl IsA<gtk::Widget>) {
        let (session, weak) = (self.clone(), widget.downgrade());
        glib::spawn_future_local(async move {
            let mut turn = 0;
            while weak.upgrade().is_some_and(|widget| widget.is_visible() || turn == 0) {
                if turn % 7 == 0 { session.refresh().await } else { session.refresh_timer().await }
                turn += 1;
                glib::timeout_future(Duration::from_millis(750)).await;
            }
        });
    }
    pub async fn refresh(self: &Rc<Self>) {
        let work = async {
            let status = self.host.local("GET", "auth/status", None).await?;
            let state = self.host.local("GET", "state", None).await?;
            let planning = self.host.local("GET", "pco/status", None).await?;
            self.needs_administrator.set(status["setupRequired"].as_bool().unwrap_or(false));
            self.state.replace(Rc::new(state));
            self.planning_center.replace(Some(PlanningCenter {
                connected: planning["connected"].as_bool().unwrap_or(false),
                organization: planning["organization"].as_str().map(str::to_owned),
            }));
            Ok::<_, crate::host::Refusal>(())
        };
        self.reachable.set(work.await.map_or_else(|refusal| refusal.status != 503, |()| true));
        self.refresh_timer().await;
    }
    async fn refresh_timer(self: &Rc<Self>) {
        if !self.busy.get() {
            let revision = |session: &Self| session.timer().map(|timer| timer.text("revision").to_owned());
            let before = revision(self);
            match self.host.local("GET", "timer", None).await {
                Ok(json) => {
                    if !self.busy.get() && revision(self) == before {
                        self.timer.replace(Some(Rc::new(Timer::new(json))));
                    }
                    self.reachable.set(true);
                }
                Err(refusal) if refusal.status == 503 => self.reachable.set(false),
                Err(_) => {}
            }
        }
        self.changed();
    }

    /// Runs something a person asked for and shows them any problem.
    pub fn attempt(&self, parent: &impl IsA<gtk::Widget>, work: impl Future<Output = Outcome> + 'static) {
        let parent = parent.clone().upcast::<gtk::Widget>().downgrade();
        glib::spawn_future_local(async move {
            if let Err(message) = work.await {
                let dialog = adw::AlertDialog::new(Some("Service Timer"), Some(&message));
                dialog.add_response("ok", "OK");
                // The button that was pressed may be gone by now.
                let window = parent.upgrade().and_then(|parent| parent.root()).and_downcast::<gtk::Window>();
                dialog.present(window.or_else(|| gtk::Application::default().active_window()).as_ref());
            }
        });
    }
    pub fn command(self: &Rc<Self>, parent: &impl IsA<gtk::Widget>, action: &str, arguments: Value) {
        let Some(timer) = self.timer().filter(|_| !self.busy.get()) else { return };
        let mut body = json!({ "action": action, "revision": timer.text("revision"), "indexAtClick": timer.index() });
        if let (Some(body), Value::Object(arguments)) = (body.as_object_mut(), arguments) {
            body.extend(arguments);
        }
        let session = self.clone();
        self.attempt(parent, async move {
            session.busy.set(true);
            let answer = session.post("timer", body).await;
            session.busy.set(false);
            session.timer.replace(Some(Rc::new(Timer::new(answer?))));
            session.changed();
            Ok(())
        });
    }

    pub async fn plans(&self) -> Outcome<Vec<Plan>> {
        let answer = self.get("pco/plans").await?;
        let list = |value: &Value| value.as_array().cloned().unwrap_or_default();
        let mut plans = Vec::new();
        for kind in list(&answer["groups"]).iter().flat_map(|group| list(&group["serviceTypes"])) {
            for plan in list(&kind["plans"]) {
                let text = |name: &str| plan[name].as_str().filter(|text| !text.is_empty()).map(str::to_owned);
                let Some(id) = text("id") else { continue };
                plans.push(Plan {
                    id,
                    title: text("title").unwrap_or_default(),
                    kind: kind["name"].as_str().map(str::to_owned).or_else(|| text("serviceTypeName")).unwrap_or_else(|| "Service".into()),
                    date: text("shortDates").or_else(|| text("sortDate")).unwrap_or_default(),
                    saved: plan["existing"].as_bool().unwrap_or(false),
                });
            }
        }
        Ok(plans)
    }
    /// Saves a plan if it is new, then puts it on every screen.
    pub async fn use_plan(self: &Rc<Self>, plan: &str) -> Outcome {
        let saved = |session: &Self| session.services().into_iter().find(|service| service.plan == plan);
        if saved(self).is_none() {
            self.post("pco/import", json!({ "planIds": [plan] })).await?;
        }
        self.refresh().await;
        let service = saved(self).ok_or("This plan is no longer available.")?;
        self.load(&service.id).await
    }
    pub async fn load(self: &Rc<Self>, service: &str) -> Outcome {
        let current = self.get("timer").await?;
        let timer = self.post("timer", json!({ "action": "load", "id": service, "revision": current["revision"] })).await?;
        self.timer.replace(Some(Rc::new(Timer::new(timer))));
        self.changed();
        Ok(())
    }
    /// A request after which everything is read again.
    pub async fn change(self: &Rc<Self>, path: &str, body: Value) -> Outcome<Value> {
        let answer = self.post(path, body).await;
        self.refresh().await;
        answer
    }

    pub async fn connect_planning_center(self: &Rc<Self>, window: Option<gtk::Window>) -> Outcome {
        self.signing_in.set(true);
        self.changed();
        let work = async {
            let start = self.post("pco/oauth/start", json!({})).await?;
            let url = start["url"].as_str().ok_or("The kiosk sent an invalid Planning Center address.")?;
            if let Some((code, state)) = self.sign_in.authorize(url, window.as_ref()).await? {
                self.post("pco/oauth/finish", json!({ "code": code, "state": state })).await?;
            }
            Ok::<_, String>(())
        };
        let outcome = work.await;
        self.signing_in.set(false);
        self.refresh().await;
        outcome
    }
    pub fn cancel_sign_in(&self) {
        self.sign_in.cancel();
    }
}
