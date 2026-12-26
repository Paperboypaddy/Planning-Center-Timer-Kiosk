//! Signs in to Planning Center with a browser on this computer. docs/ACCOUNTS.md
//! describes the exchange. The host keeps the PKCE verifier and the tokens; this
//! only passes on the one-time code that the browser brings back.
use crate::i18n::{self, tr};
use gtk::glib;
use std::{
    cell::RefCell,
    fs,
    io::{self, Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    os::unix::{fs::DirBuilderExt, process::CommandExt},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{Arc, atomic::{AtomicBool, Ordering}},
    thread,
    time::{Duration, Instant},
};

const CLIENT_ID: &str = "fffbf6568b9cac11b5d9dbc3fc725cef7c1fa1ba87768375da62c739728bf079";
const CALLBACK: &str = "http://127.0.0.1:3001/api/pco/oauth/callback";
const PORT: u16 = 3001;

fn unescape(text: &str) -> Option<String> {
    glib::Uri::unescape_string(&text.replace('+', " "), None).map(Into::into)
}
fn pairs(query: &str) -> Option<Vec<(String, String)>> {
    query.split('&').map(|pair| pair.split_once('=').and_then(|(name, value)| Some((unescape(name)?, unescape(value)?)))).collect()
}

/// Accepts only this app's own Planning Center sign-in page, and returns its state.
fn validate(url: &str) -> Option<String> {
    let query = pairs(url.strip_prefix("https://api.planningcenteronline.com/oauth/authorize?").filter(|query| !query.contains('#'))?)?;
    let one = |name: &str| {
        let mut values = query.iter().filter(|(key, _)| key == name).map(|(_, value)| value.as_str());
        values.next().filter(|_| values.next().is_none())
    };
    let fixed = [("client_id", CLIENT_ID), ("redirect_uri", CALLBACK), ("response_type", "code"), ("scope", "openid services"), ("code_challenge_method", "S256")];
    let random = |name| one(name).is_some_and(|value| value.len() == 43 && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte)));
    let valid = query.len() == fixed.len() + 3
        && fixed.iter().all(|(name, value)| one(name) == Some(value))
        && ["state", "nonce", "code_challenge"].into_iter().all(random);
    one("state").filter(|_| valid).map(str::to_owned)
}

#[derive(Debug, PartialEq)]
enum Visit {
    Code(String),
    Cancelled,
    Other,
}

/// Reads the first line of what a browser sent.
fn visit(request: &str, state: &str) -> Visit {
    let parts: Vec<_> = request.lines().next().unwrap_or_default().split(' ').collect();
    let ["GET", target, _] = parts[..] else { return Visit::Other };
    let Some(query) = target.strip_prefix("/api/pco/oauth/callback?").and_then(pairs) else { return Visit::Other };
    let values = |name: &str| query.iter().filter(|(key, _)| key == name).map(|(_, value)| value.clone()).collect::<Vec<_>>();
    if values("state") != [state] {
        return Visit::Other;
    }
    match &values("code")[..] {
        [code] if !code.is_empty() && code.len() <= 2048 => Visit::Code(code.clone()),
        _ => Visit::Cancelled,
    }
}

fn page(title: &str, text: &str) -> String {
    let language = i18n::language();
    let page = format!(
        "<!doctype html><html lang=\"{language}\"><meta charset=\"utf-8\"><title>Service Timer</title>\
         <style>:root{{color-scheme:light dark}}body{{font:17px/1.5 system-ui;display:grid;place-content:center;height:90vh;text-align:center}}h1{{font-size:28px;margin:0}}</style>\
         <h1>{title}</h1><p>{text}</p></html>"
    );
    format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{page}",
        page.len()
    )
}

type Outcome = Result<String, String>;

fn answer(mut stream: TcpStream, state: &str, done: &AtomicBool, outcome: &async_channel::Sender<Outcome>) -> io::Result<()> {
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(Duration::from_secs(10)))?;
    stream.set_write_timeout(Some(Duration::from_secs(10)))?;
    let mut bytes = Vec::new();
    let mut chunk = [0; 4096];
    while bytes.len() < 16_384 && !bytes.contains(&b'\n') {
        match stream.read(&mut chunk)? {
            0 => return Ok(()),
            count => bytes.extend_from_slice(&chunk[..count]),
        }
    }
    let visit = visit(&String::from_utf8_lossy(&bytes), state);
    let first = visit != Visit::Other && !done.swap(true, Ordering::AcqRel);
    let (title, text) = match visit {
        Visit::Code(code) if first => {
            let _ = outcome.try_send(Ok(code));
            (tr("You are signed in"), tr("Close this page and return to Service Timer."))
        }
        Visit::Cancelled if first => {
            let _ = outcome.try_send(Err(tr("Planning Center sign-in was cancelled.").into()));
            (tr("Sign-in cancelled"), tr("Return to Service Timer to try again."))
        }
        _ => (tr("This page has expired"), tr("Return to Service Timer and start again.")),
    };
    stream.write_all(page(title, text).as_bytes())
}

/// Waits on this computer's own address for the browser to return. Says so once
/// it is open, then gives the code or the reason there is none.
fn listen(state: String, cancelled: Arc<AtomicBool>, port: u16) -> (async_channel::Receiver<Result<u16, String>>, async_channel::Receiver<Outcome>) {
    let (opened, is_open) = async_channel::bounded(1);
    let (outcome, result) = async_channel::bounded(1);
    thread::spawn(move || {
        // The port can stay in use for a moment after the sign-in before this one.
        let listener = (0..15).find_map(|attempt| {
            if attempt > 0 {
                thread::sleep(Duration::from_millis(200));
            }
            TcpListener::bind((Ipv4Addr::LOCALHOST, port)).and_then(|listener| {
                listener.set_nonblocking(true)?;
                Ok((listener.local_addr()?.port(), listener))
            }).ok()
        });
        let Some((bound_port, listener)) = listener else {
            let _ = opened.try_send(Err(tr("Another sign-in is open on this computer. Close it and try again.").into()));
            return;
        };
        let _ = opened.try_send(Ok(bound_port));
        let done = Arc::new(AtomicBool::new(false));
        let deadline = Instant::now() + Duration::from_secs(600);
        while !done.load(Ordering::Acquire) && !cancelled.load(Ordering::Acquire) {
            if Instant::now() > deadline {
                let _ = outcome.try_send(Err(tr("Sign-in timed out. Try again.").into()));
                return;
            }
            match listener.accept() {
                // A browser may open spare connections, so none may hold up another.
                Ok((stream, _)) => {
                    let (state, done, outcome) = (state.clone(), done.clone(), outcome.clone());
                    thread::spawn(move || drop(answer(stream, &state, &done, &outcome)));
                }
                Err(_) => thread::sleep(Duration::from_millis(40)),
            }
        }
    });
    (is_open, result)
}

/// The browser of a dedicated kiosk, with a profile that goes away afterwards.
struct KioskBrowser {
    child: Child,
    profile: PathBuf,
}

impl KioskBrowser {
    fn open(url: &str) -> Option<Self> {
        let path = |name: &&str| std::env::split_paths(&std::env::var_os("PATH")?).map(|dir| dir.join(name)).find(|path| path.is_file());
        let chromium = ["google-chrome-stable", "google-chrome", "chromium", "chromium-browser"].iter().find_map(path);
        let (program, firefox) = match chromium {
            Some(program) => (program, false),
            None => (["firefox-esr", "firefox"].iter().find_map(path)?, true),
        };
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_nanos();
        let profile = std::env::temp_dir().join(format!("service-timer-browser-{stamp}"));
        fs::DirBuilder::new().mode(0o700).create(&profile).ok()?;
        let mut command = Command::new(program);
        if firefox {
            command.arg("--new-instance").arg("--profile").arg(&profile).arg(url);
        } else {
            command.arg(format!("--app={url}")).arg(format!("--user-data-dir={}", profile.display()));
            command.args(["--no-first-run", "--no-default-browser-check", "--disable-sync", "--password-store=basic", "--start-maximized"]);
            if std::env::var_os("WAYLAND_DISPLAY").is_some() {
                command.arg("--ozone-platform=wayland");
            }
        }
        // Its own group, so every one of its processes ends with it.
        command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).process_group(0);
        match command.spawn() {
            Ok(child) => Some(Self { child, profile }),
            Err(_) => {
                let _ = fs::remove_dir_all(&profile);
                None
            }
        }
    }
    fn closed(&mut self) -> bool {
        self.child.try_wait().is_ok_and(|status| status.is_some())
    }
    fn close(mut self) {
        thread::spawn(move || {
            let group = nix::unistd::Pid::from_raw(self.child.id() as i32);
            let _ = nix::sys::signal::killpg(group, nix::sys::signal::Signal::SIGTERM);
            for _ in 0..30 {
                if self.closed() {
                    break;
                }
                thread::sleep(Duration::from_millis(100));
            }
            let _ = nix::sys::signal::killpg(group, nix::sys::signal::Signal::SIGKILL);
            let _ = self.child.wait();
            let _ = fs::remove_dir_all(&self.profile);
        });
    }
}

pub struct SignIn {
    dedicated: bool,
    synthetic: bool,
    current: RefCell<Option<Arc<AtomicBool>>>,
}

impl SignIn {
    pub fn new(dedicated: bool, synthetic: bool) -> Self {
        Self { dedicated, synthetic, current: RefCell::default() }
    }

    pub fn cancel(&self) {
        if let Some(cancelled) = self.current.take() {
            cancelled.store(true, Ordering::Release);
        }
    }

    /// The code and the state, None when the person cancelled, or a message.
    pub async fn authorize(&self, url: &str, window: Option<&gtk::Window>) -> Result<Option<(String, String)>, String> {
        let state = validate(url).ok_or(tr("The kiosk sent an invalid Planning Center address."))?;
        self.cancel();
        let cancelled = Arc::new(AtomicBool::new(false));
        self.current.replace(Some(cancelled.clone()));
        let (is_open, result) = listen(state.clone(), cancelled.clone(), PORT);
        is_open.recv().await.unwrap_or_else(|_| Err(tr("Could not start the sign-in.").into()))?;

        let no_browser = tr("Could not open a browser. Install one, or scan the code on the kiosk screen with your phone.");
        let mut browser = None;
        if cfg!(any(test, debug_assertions, feature = "qa")) && self.synthetic {
            let state = state.clone();
            thread::spawn(move || {
                let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, PORT))?;
                write!(stream, "GET /api/pco/oauth/callback?code=fixture-code&state={state} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")?;
                stream.read_to_string(&mut String::new())
            });
        } else if self.dedicated {
            browser = Some(KioskBrowser::open(url).ok_or(no_browser).inspect_err(|_| self.cancel())?);
        } else if gtk::UriLauncher::new(url).launch_future(window).await.is_err() {
            self.cancel();
            return Err(no_browser.into());
        }

        let outcome = loop {
            let wait = glib::future_with_timeout(Duration::from_millis(300), result.recv());
            if let Ok(outcome) = wait.await {
                // A closed channel means that nobody waits any more.
                break outcome.map_or(Ok(None), |outcome| outcome.map(Some));
            }
            if cancelled.load(Ordering::Acquire) {
                break Ok(None);
            }
            if browser.as_mut().is_some_and(KioskBrowser::closed) {
                cancelled.store(true, Ordering::Release);
                break Ok(None);
            }
        };
        if let Some(browser) = browser {
            // Long enough to read that the sign-in worked.
            if matches!(outcome, Ok(Some(_))) {
                glib::timeout_future(Duration::from_millis(1200)).await;
            }
            browser.close();
        }
        if self.current.borrow().as_ref().is_some_and(|current| Arc::ptr_eq(current, &cancelled)) {
            self.current.take();
        }
        outcome.map(|code| code.map(|code| (code, state)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn address() -> String {
        let random = "a".repeat(43);
        format!("https://api.planningcenteronline.com/oauth/authorize?client_id={CLIENT_ID}&redirect_uri=http%3A%2F%2F127.0.0.1%3A3001%2Fapi%2Fpco%2Foauth%2Fcallback\
            &response_type=code&scope=openid%20services&state={random}&nonce={random}&code_challenge={random}&code_challenge_method=S256")
    }

    #[test]
    fn only_our_own_sign_in_page_opens() {
        assert_eq!(validate(&address()), Some("a".repeat(43)));
        for (from, to) in [("https://api.planningcenteronline.com/", "https://api.planningcenteronline.com.example.com/"), ("https:", "http:"),
            ("openid%20services", "openid%20people"), ("client_id=f", "client_id=e"), ("127.0.0.1", "192.0.2.1"), ("state=a", "state="), ("S256", "plain"),
            ("&response_type=code", "&response_type=code&response_type=code"), ("&nonce", "&extra=1&nonce"), ("S256", "S256#x")] {
            assert!(address().contains(from));
            assert_eq!(validate(&address().replacen(from, to, 1)), None, "{to}");
        }
    }

    #[test]
    fn the_browser_brings_back_one_code() {
        let line = |target: &str| visit(&format!("GET {target} HTTP/1.1\r\nHost: x\r\n"), "abc");
        assert_eq!(line("/api/pco/oauth/callback?code=one%2Dtime&state=abc"), Visit::Code("one-time".into()));
        assert_eq!(line("/api/pco/oauth/callback?error=access_denied&state=abc"), Visit::Cancelled);
        assert_eq!(line("/api/pco/oauth/callback?code=a&code=b&state=abc"), Visit::Cancelled);
        for other in ["/favicon.ico", "/api/pco/oauth/callback?code=a&state=other", "/api/pco/oauth/callback?code=a", "/api/pco/oauth/callback?code=a&state=abc&state=abc"] {
            assert_eq!(line(other), Visit::Other, "{other}");
        }
        assert_eq!(visit("POST /api/pco/oauth/callback?code=a&state=abc HTTP/1.1\r\n", "abc"), Visit::Other);
    }

    #[test]
    fn the_listener_answers_once_and_closes() {
        // Parallel suites and the running app must not share the callback port.
        let (is_open, result) = listen("abc".into(), Arc::new(AtomicBool::new(false)), 0);
        let port = is_open.recv_blocking().unwrap().unwrap();
        let get = |target: &str| {
            let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
            write!(stream, "GET {target} HTTP/1.1\r\n\r\n").unwrap();
            let mut reply = String::new();
            stream.read_to_string(&mut reply).unwrap();
            reply
        };
        // An idle connection must not hold up the browser.
        let _idle = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        assert!(get("/favicon.ico").contains(tr("This page has expired")));
        let reply = get("/api/pco/oauth/callback?code=fixture&state=abc");
        assert!(reply.contains(tr("You are signed in")) && reply.contains("no-store") && !reply.contains("fixture"));
        assert!(reply.contains(&format!("lang=\"{}\"", i18n::language())));
        let (headers, body) = reply.split_once("\r\n\r\n").unwrap();
        assert!(headers.contains(&format!("Content-Length: {}", body.len())));
        assert_eq!(result.recv_blocking().unwrap(), Ok("fixture".into()));
        let deadline = Instant::now() + Duration::from_secs(2);
        while !is_open.is_closed() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        assert!(is_open.is_closed());
        assert!(TcpStream::connect((Ipv4Addr::LOCALHOST, port)).is_err());
    }
}
