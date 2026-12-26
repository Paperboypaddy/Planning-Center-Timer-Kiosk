//! The kiosk itself: the shared host, its files, its network listener and
//! Bluetooth.
mod bluetooth;
mod commands;
mod cues;
mod http;
mod identity;
mod js;
mod network;
mod server;
mod storage;

use crate::i18n::tr;
use crate::options::{Options, VERSION};
use js::{Bridge, Message, Reply};
use serde_json::{Map, Value, json};
use std::{
    fs::File,
    net::{Ipv4Addr, SocketAddr, TcpListener},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock, Weak, mpsc},
    thread,
    time::{Duration, Instant},
};

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const STARTING: &str = "The kiosk is starting. Try again in a moment.";

/// An answer to one of this app's own windows that is not a success.
#[derive(Clone, Debug)]
pub struct Refusal {
    pub status: u16,
    pub message: String,
}

pub struct Host {
    queue: Mutex<mpsc::Sender<Message>>,
    port: u16,
    loopback: bool,
    announcement: Mutex<Option<network::Announcement>>,
    /// Stands in for the network cards while the screens are photographed.
    pretend: Option<PathBuf>,
    without: Option<String>,
    bridge: Arc<Bridge>,
    // Held until exit, so two copies never write the same files.
    _lock: File,
}

fn device(options: &Options) -> Value {
    let unit = ["/usr/lib/systemd/system", "/lib/systemd/system"].iter().any(|dir| Path::new(dir).join(commands::UPDATE_UNIT).exists());
    json!({
        "version": VERSION, "updateRepo": options.update_repo, "headless": options.headless, "cec": commands::find("cec-client").is_some(),
        // A desktop has its own network settings.
        "wifi": options.dedicated && commands::find("nmcli").is_some(), "setup": options.dedicated.then_some(options.setup), "canUpdate": options.dedicated && unit, "canReboot": options.dedicated,
        "legacyKey": options.legacy_key,
    })
}

impl Host {
    pub fn start(options: &Options) -> Result<Arc<Self>> {
        let storage = storage::Storage::open(&options.data)?;
        let lock = File::options().write(true).create(true).truncate(false).mode(0o600).open(options.data.join(".lock"))?;
        lock.try_lock().map_err(|_| "Service Timer is already running.")?;
        let identity = Arc::new(identity::Identity::load(&options.data)?);
        let bridge = Arc::new(Bridge {
            storage,
            identity: identity.clone(),
            client: http::Client::new(&options.update_repo),
            device: device(options),
            synthetic: options.qa.planning_center,
            #[cfg(test)]
            cue_requests: Mutex::default(),
            bluetooth: Default::default(),
            started: Instant::now(),
            host: OnceLock::new(),
        });

        let (queue, messages) = mpsc::channel();
        let (started, ready) = mpsc::channel();
        let (own, theirs) = (queue.clone(), bridge.clone());
        thread::Builder::new().name("host".into()).stack_size(8 * 1024 * 1024).spawn(move || {
            js::run(theirs, own, messages, move |result| drop(started.send(result)));
        })?;
        ready.recv_timeout(Duration::from_secs(20))??;

        let ip = if options.qa.loopback { Ipv4Addr::LOCALHOST } else { Ipv4Addr::UNSPECIFIED };
        let bind = |port| TcpListener::bind(SocketAddr::from((ip, port)));
        let mut listeners = Vec::new();
        for port in &options.ports {
            match bind(*port) {
                Ok(listener) => listeners.push(listener),
                Err(error) => eprintln!("Port {port} is not available: {error}"),
            }
        }
        // Any port still works: phones find it by the code or by discovery.
        if listeners.is_empty() {
            listeners.push(bind(0)?);
        }
        let port = listeners[0].local_addr()?.port();
        let announcement = if options.qa.loopback { None } else { network::Announcement::new(port) };
        let host = Arc::new(Self {
            queue: Mutex::new(queue), port, loopback: options.qa.loopback, announcement: Mutex::new(announcement),
            pretend: options.qa.network.clone(), without: options.qa.without.clone(), bridge: bridge.clone(), _lock: lock,
        });
        let _ = bridge.host.set(Arc::downgrade(&host));
        for listener in listeners {
            server::listen(listener, Arc::downgrade(&host), identity.clone())?;
        }
        host.keep_time()?;
        println!("Service Timer {VERSION} is ready on port {port}.");
        Ok(host)
    }

    /// The schedules, the network and the announcement, away from the screen's own loop.
    fn keep_time(self: &Arc<Self>) -> Result<()> {
        let host: Weak<Self> = Arc::downgrade(self);
        thread::Builder::new().name("host-clock".into()).spawn(move || {
            let (mut tick, mut refresh) = (Instant::now(), Instant::now() + Duration::from_secs(180));
            loop {
                let Some(host) = host.upgrade() else { return };
                if let Some(announcement) = lock(&host.announcement).as_mut() {
                    announcement.update(&host.addresses().iter().map(|found| found.address).collect::<Vec<_>>());
                }
                host.call("serviceTimerNetwork", String::new(), Box::new(drop));
                if Instant::now() >= tick {
                    tick = Instant::now() + Duration::from_secs(30);
                    host.call("serviceTimerTick", String::new(), Box::new(drop));
                }
                if Instant::now() >= refresh {
                    refresh = Instant::now() + Duration::from_secs(180);
                    host.call("serviceTimerRefresh", String::new(), Box::new(drop));
                }
                drop(host);
                thread::sleep(Duration::from_secs(5));
            }
        })?;
        Ok(())
    }

    /// Before the app ends: tells the network that this kiosk is gone.
    pub fn leave(&self) {
        lock(&self.announcement).take();
        self.bridge.bluetooth.stop();
    }

    /// How this computer is reached now, its own hotspot included.
    fn addresses(&self) -> Vec<network::Address> {
        match &self.pretend {
            Some(file) if file.exists() => network::pretend(file),
            _ if self.loopback => vec![network::Address { device: "lo".into(), address: Ipv4Addr::LOCALHOST, prefix: 8 }],
            _ => network::addresses().into_iter().filter(|found| self.without.as_ref() != Some(&found.device)).collect(),
        }
    }
    fn pretends_bluetooth(&self) -> bool {
        self.pretend.as_ref().is_some_and(|file| std::fs::read_to_string(file).is_ok_and(|text| text.lines().any(|line| line == "bluetooth")))
    }
    fn url(&self, address: Ipv4Addr) -> String {
        format!("https://{address}:{}", self.port)
    }

    fn call(&self, function: &'static str, argument: String, reply: Reply) {
        if let Err(mpsc::SendError(Message::Call { reply, .. })) = lock(&self.queue).send(Message::Call { function, argument, reply }) {
            reply(None);
        }
    }

    /// A request that came over the network.
    fn dispatch(&self, request: &Value, wait: Duration) -> Answer {
        let (sender, receiver) = mpsc::sync_channel(1);
        self.call("serviceTimerDispatch", request.to_string(), Box::new(move |reply| drop(sender.try_send(reply))));
        let failed = |message: &str| (502, json!({ "error": message }), None);
        match receiver.recv_timeout(wait) {
            Ok(Some(text)) => reply_parts(&text).unwrap_or_else(|| failed("Invalid host response.")),
            _ => failed("Could not complete the kiosk request."),
        }
    }

    async fn ask(&self, function: &'static str, argument: String) -> Option<String> {
        let (sender, receiver) = async_channel::bounded(1);
        self.call(function, argument, Box::new(move |reply| drop(sender.try_send(reply))));
        receiver.recv().await.ok().flatten()
    }

    /// For this app's own windows. Network requests never reach this.
    pub async fn local(&self, method: &str, path: &str, body: Option<Value>) -> std::result::Result<Value, Refusal> {
        let request = json!({ "method": method, "path": format!("/api/{path}"), "body": body });
        let reply = self.ask("serviceTimerDispatchLocal", request.to_string()).await;
        match reply.as_deref().and_then(reply_parts) {
            Some((status, body, _)) if status < 400 => Ok(body),
            Some((status, body, _)) => {
                let reason = body["localizedError"].as_str().or_else(|| body["error"].as_str());
                let message = tr(reason.unwrap_or("The kiosk could not complete this request.")).into();
                Err(Refusal { status, message })
            }
            None => Err(Refusal { status: 503, message: tr(STARTING).into() }),
        }
    }

    /// Everything the kiosk screen shows now.
    pub async fn display(&self) -> Option<Value> {
        let addresses: Vec<_> = self.addresses().iter().map(|found| self.url(found.address)).collect();
        serde_json::from_str(&self.ask("serviceTimerDisplay", json!(addresses).to_string()).await?).ok()
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        let _ = lock(&self.queue).send(Message::Stop);
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Status, body and headers of a reply from the bundle.
type Answer = (u16, Value, Option<Map<String, Value>>);

fn reply_parts(text: &str) -> Option<Answer> {
    let mut reply: Value = serde_json::from_str(text).ok()?;
    let status = u16::try_from(reply["status"].as_u64()?).ok()?;
    let body = reply["body"].take();
    let headers = match reply["headers"].take() {
        Value::Object(headers) => Some(headers),
        _ => None,
    };
    body.is_object().then_some((status, body, headers))
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::options::Qa;
    use std::{path::PathBuf, sync::atomic::{AtomicU32, Ordering}};

    /// A new empty folder below cargo's own target folder.
    pub fn folder(name: &str) -> PathBuf {
        static COUNT: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!("service-timer-{}-{}-{name}", std::process::id(), COUNT.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    pub fn options(data: PathBuf) -> Options {
        Options {
            data, headless: false, windowed: false, dedicated: false, setup: "auto", ports: vec![], update_repo: "example/kiosk".into(),
            legacy_key: None, qa: Qa { loopback: true, planning_center: true, ..Default::default() },
        }
    }
    fn wait<T>(future: impl Future<Output = T>) -> T {
        gtk::glib::MainContext::new().block_on(future)
    }

    #[test]
    fn broken_settings_do_not_reopen_setup() {
        let dir = folder("settings-recovery");
        let path = dir.join("config.json");
        for damaged in ["{", r#"{"admin":{"username":"owner"}}"#] {
            std::fs::write(&path, damaged).unwrap();
            assert!(Host::start(&options(dir.clone())).is_err());
            assert_eq!(std::fs::read_to_string(&path).unwrap(), damaged);
        }
        std::fs::write(&path, r#"{"admin":{"username":"owner","passwordHash":"saved"}}"#).unwrap();
        let host = Host::start(&options(dir)).unwrap();
        assert_eq!(wait(host.local("GET", "auth/status", None)).unwrap()["setupRequired"], false);
    }

    // Exercise the Linux elapsedMs bridge and the TV routes together. A headless
    // kiosk only counts a display once it asks for a picture.
    #[test]
    fn headless_kiosk_tracks_the_following_tv_until_revoked() {
        let mut config = options(folder("headless-display"));
        config.headless = true;
        let host = Host::start(&config).unwrap();
        let connected =
            || wait(host.local("GET", "health", None)).unwrap()["kiosk"]["connected"].clone();
        let post = |path: &str, body: Value| wait(host.local("POST", path, Some(body))).unwrap();
        let dispatch = |request| host.dispatch(&request, Duration::from_secs(10));

        let invitation = post("displays/enroll", json!({ "name": "Lobby" }));
        let (status, tv, _) = dispatch(json!({
            "method": "POST", "path": "/api/tv-display/enroll",
            "headers": { "content-type": "application/json" },
            "body": { "code": invitation["code"] }, "peer": "192.0.2.5"
        }));
        assert_eq!(status, 200);
        assert_eq!(connected(), false);
        let snapshot = |language: &str| {
            dispatch(json!({
                "method": "GET", "path": "/api/tv-display/snapshot", "peer": "192.0.2.5",
                "headers": {
                    "authorization": format!("Bearer {}", tv["token"].as_str().unwrap()),
                    "accept-language": language
                }
            }))
        };
        let (status, picture, _) = snapshot("es-MX");
        assert_eq!(status, 200);
        assert_eq!(picture["display"], "Lobby");
        assert_eq!(picture["view"]["title"], "Conéctate a tu red");
        assert_eq!(connected(), true);
        assert_eq!(snapshot("en").1["view"]["title"], "Connect to your network");
        post("displays/revoke", json!({ "id": tv["id"] }));
        assert_eq!(connected(), false);
        assert_eq!(snapshot("es").0, 401);
    }

    /// Exercise the real clock, QuickJS and worker queue without any client
    /// polling the timer or the display after the countdown starts.
    fn run_until_idle_cue(host: &Host, loaded: &Value) -> Value {
        let post = |path: &str, body: Value| wait(host.local("POST", path, Some(body))).unwrap();
        let connected = post("cues/connections", json!({
            "revision": loaded["automation"]["revision"], "connection": { "address": "192.168.1.5", "port": 1025 }
        }));
        let saved = post("cues", json!({
            "revision": connected["revision"], "serviceId": connected["serviceId"],
            "cues": [{ "itemId": connected["items"][0]["id"], "when": "overtime", "action": "stage", "value": "Synthetic message" }]
        }));
        post("cues/enabled", json!({ "revision": saved["revision"], "enabled": true }));
        let short = post("timer", json!({ "action": "duration", "seconds": 1, "revision": loaded["revision"], "indexAtClick": loaded["index"] }));
        let started = post("timer", json!({ "action": "start", "revision": short["revision"], "indexAtClick": short["index"] }));
        assert_eq!(started["automation"]["next"]["at"], started["deadline"]);

        // Wait for durable delivery, not just the initial reservation.
        let until = Instant::now() + Duration::from_secs(10);
        loop {
            let state = host.bridge.storage.read("host.timer.json").unwrap().unwrap();
            let recent = &state["automation"]["recent"];
            if recent[0]["status"] == "sent" {
                assert_eq!(recent.as_array().unwrap().len(), 1);
                assert_eq!(recent[0]["at"], started["deadline"]);
                assert_eq!(*lock(&host.bridge.cue_requests), [json!({
                    "address": "192.168.1.5", "port": 1025, "method": "PUT", "path": "/v1/stage/message", "body": "Synthetic message"
                })]);
                return recent.clone();
            }
            assert!(Instant::now() < until, "No automatic delivery while idle: {recent}");
            thread::sleep(Duration::from_millis(25));
        }
    }

    /// The real bundle in the real runtime: setup, sign-in, a service, the
    /// timer, a restart and an older kiosk's files.
    #[test]
    fn the_bundled_host_runs_a_service_and_keeps_it_after_a_restart() {
        let dir = folder("host");
        let host = Host::start(&options(dir.clone())).unwrap();
        assert!(Host::start(&options(dir.clone())).is_err(), "a second copy must not start");
        let get = |host: &Host, path: &str| wait(host.local("GET", path, None)).unwrap();
        let post = |host: &Host, path: &str, body: Value| wait(host.local("POST", path, Some(body)));
        let screen = |host: &Host| wait(host.display()).unwrap();

        assert_eq!(screen(&host)["view"]["screen"], "setup");
        assert_eq!(screen(&host)["view"]["title"], tr("Set up Service Timer"));
        assert_eq!(get(&host, "auth/status")["setupRequired"], true);
        let refusal = post(&host, "auth/setup", json!({ "username": "owner", "password": "short" })).unwrap_err();
        assert_eq!(refusal.status, 400);
        assert!(refusal.message.contains(if crate::i18n::language() == "es" { "contraseña" } else { "password" }));
        post(&host, "auth/setup", json!({ "username": "owner", "password": "synthetic-password" })).unwrap();
        assert_eq!(screen(&host)["view"]["screen"], "signin");
        let url = post(&host, "pco/oauth/start", json!({})).unwrap()["url"].as_str().unwrap().to_owned();
        let state = url.split(['?', '&']).find_map(|part| part.strip_prefix("state=")).unwrap().to_owned();
        post(&host, "pco/oauth/finish", json!({ "code": "fixture-code", "state": state })).unwrap();
        assert_eq!(screen(&host)["view"]["screen"], "ready");
        let plans = get(&host, "pco/plans");
        let plan = &plans["groups"][0]["serviceTypes"][0]["plans"][0]["id"];
        let made = post(&host, "pco/import", json!({ "planIds": [plan] })).unwrap();
        let revision = get(&host, "timer")["revision"].clone();
        let loaded = post(&host, "timer", json!({ "action": "load", "id": made["created"][0]["id"], "revision": revision })).unwrap();
        assert_eq!(loaded["capabilities"]["cues"], 1);
        assert_eq!(get(&host, "cues")["enabled"], false);
        let recent = run_until_idle_cue(&host, &loaded);
        let picture = screen(&host);
        assert_eq!(picture["view"]["screen"], "timer");
        assert!(picture["deadline"].is_number());

        let network = json!({ "method": "GET", "path": "/api/state", "headers": {}, "body": null, "peer": "192.0.2.1", "query": {} });
        assert_eq!(host.dispatch(&network, Duration::from_secs(20)).0, 401);
        for path in ["/api/../state", "/api/display", "/index.html"] {
            let mut other = network.clone();
            other["path"] = path.into();
            assert!(host.dispatch(&other, Duration::from_secs(20)).0 >= 400, "{path}");
        }

        drop(host);
        let again = (0..50).find_map(|_| {
            thread::sleep(Duration::from_millis(100));
            Host::start(&options(dir.clone())).ok()
        });
        let host = again.expect("the first copy let go of the files");
        assert_eq!(screen(&host)["deadline"], picture["deadline"]);
        assert_eq!(get(&host, "cues")["recent"], recent);
        assert!(lock(&host.bridge.cue_requests).is_empty());
        assert_eq!(get(&host, "pco/status")["connected"], true);
        let config = std::fs::read_to_string(dir.join("config.json")).unwrap();
        assert!(config.contains("$2b$10$") && !config.contains("synthetic-password") && !config.contains("oken\": \""));
    }
}
