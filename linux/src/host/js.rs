//! Runs the shared JavaScript host on its own thread. Everything goes through
//! one queue, so the bundle never sees two calls at once.
use super::{Host, Result, bluetooth::Bluetooth, commands, cues, http::Client, identity::{Identity, hex, sha256}, server, storage::Storage};
use aws_lc_rs::{constant_time, rand};
use base64::{Engine, prelude::{BASE64_STANDARD, BASE64_URL_SAFE_NO_PAD}};
use rquickjs::{CatchResultExt, Context, Ctx, Function, Runtime};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    cell::RefCell,
    rc::Rc,
    sync::{Arc, Once, OnceLock, Weak, mpsc::{Receiver, RecvTimeoutError, Sender}},
    thread,
    time::{Duration, Instant},
};

#[cfg(not(any(test, debug_assertions, feature = "qa")))]
const BUNDLE: &str = include_str!(concat!(env!("OUT_DIR"), "/host.js"));
#[cfg(any(test, debug_assertions, feature = "qa"))]
const BUNDLE: &str = include_str!(concat!(env!("OUT_DIR"), "/host-qa.js"));
const PRELUDE: &str = r#"(() => {
  const { call, start, reply } = globalThis.__app;
  delete globalThis.__app;
  const waiting = new Map();
  let last = 0;
  const run = (name, args) => new Promise(resolve => {
    waiting.set(last += 1, resolve);
    start(last, name, args);
  });
  globalThis.TVNative = { call, run, async cueHttp(address, port, method, path, body = '') {
    const result = await run('cueHttp', JSON.stringify({ address, port, method, path, body }));
    if (!JSON.parse(result).ok) throw new Error('ProPresenter request failed.');
  } };
  globalThis.__finished = (id, result) => {
    const resolve = waiting.get(id);
    waiting.delete(id);
    if (resolve) resolve(result);
  };
  globalThis.__begin = async (id, name, argument) => {
    let result;
    try { result = String(await globalThis[name](argument)); } catch {}
    reply(id, result ?? null);
  };
})();"#;

/// Called once, with None when the host could not answer.
pub type Reply = Box<dyn FnOnce(Option<String>) + Send>;

pub enum Message {
    Call { function: &'static str, argument: String, reply: Reply },
    Finished { id: u32, result: String },
    CueTick,
    Stop,
}

/// What the bundle can reach.
pub struct Bridge {
    pub storage: Storage,
    pub identity: Arc<Identity>,
    pub client: Client,
    pub device: Value,
    pub synthetic: bool,
    #[cfg(test)]
    pub cue_requests: std::sync::Mutex<Vec<Value>>,
    pub bluetooth: Bluetooth,
    pub started: Instant,
    /// Set once the listener is open.
    pub host: OnceLock<Weak<Host>>,
}

fn random(count: usize) -> Result<Vec<u8>> {
    let mut bytes = vec![0; count];
    rand::fill(&mut bytes).map_err(|_| "no random numbers")?;
    Ok(bytes)
}

impl Bridge {
    fn host(&self) -> Option<Arc<Host>> {
        self.host.get()?.upgrade()
    }

    /// Phones find a scanned kiosk by this name.
    fn start_bluetooth(&self) -> Result<()> {
        let host = self.host.get().ok_or("still starting")?.clone();
        if host.upgrade().is_some_and(|host| host.pretends_bluetooth()) {
            return Ok(());
        }
        let identity = self.identity.clone();
        let name = format!("Service Timer {}", identity.fingerprint_hex()[..4].to_uppercase());
        self.bluetooth.start(name, move |stream| {
            let _ = server::serve(stream, "bluetooth", "bluetooth", &identity, server::answer(&host));
        })
    }

    /// Answers at once, on the host's thread.
    fn call(&self, method: &str, args: &Value) -> Result<Value> {
        let text = |name: &str| args[name].as_str().ok_or("missing text");
        Ok(match method {
            "elapsedMs" => json!(crate::clock::elapsed_ms()?),
            "qaPco" => json!(self.synthetic),
            "device" => self.device.clone(),
            "read" => self.storage.read(text("name")?)?.unwrap_or(Value::Null),
            "save" => self.storage.save(text("name")?, &args["value"]).map(|()| Value::Null)?,
            "remove" => self.storage.remove(text("name")?).map(|()| Value::Null)?,
            "exists" => json!(self.storage.exists(text("name")?)?),
            "readText" => json!(self.storage.read_text(text("name")?)?),
            "writeText" => self.storage.write_text(text("name")?, text("text")?).map(|()| Value::Null)?,
            "rename" => self.storage.rename(text("from")?, text("to")?).map(|()| Value::Null)?,
            "randomBytes" => match args["count"].as_u64() {
                Some(count @ 1..=1024) => json!(random(count as usize)?),
                _ => return Err("invalid count".into()),
            },
            "base64" => {
                let bytes = args["bytes"].as_array().ok_or("missing bytes")?.iter().map(|byte| byte.as_u64().and_then(|byte| u8::try_from(byte).ok()));
                json!(BASE64_STANDARD.encode(bytes.collect::<Option<Vec<u8>>>().ok_or("invalid bytes")?))
            }
            "randomToken" => json!(BASE64_URL_SAFE_NO_PAD.encode(random(32)?)),
            "challenge" => json!(BASE64_URL_SAFE_NO_PAD.encode(sha256(text("text")?.as_bytes()))),
            "sha256Hex" => json!(hex(&sha256(text("text")?.as_bytes()))),
            "equal" => json!(constant_time::verify_slices_are_equal(text("a")?.as_bytes(), text("b")?.as_bytes()).is_ok()),
            "uuid" => {
                let mut bytes = random(16)?;
                bytes[6] = bytes[6] & 0x0f | 0x40;
                bytes[8] = bytes[8] & 0x3f | 0x80;
                let text = hex(&bytes);
                json!([&text[..8], &text[8..12], &text[12..16], &text[16..20], &text[20..]].join("-"))
            }
            "fingerprint" => json!(self.identity.fingerprint()),
            "fingerprintHex" => json!(self.identity.fingerprint_hex()),
            // Milliseconds that no change of the clock can move.
            "uptime" => json!(self.started.elapsed().as_millis() as u64),
            "addresses" => {
                let Some(host) = self.host() else { return Ok(json!([])) };
                let found = host.addresses();
                json!(found.iter().map(|found| json!({
                    "device": found.device, "address": found.address.to_string(), "prefix": found.prefix, "url": host.url(found.address),
                })).collect::<Vec<_>>())
            }
            "bluetooth" => {
                let (running, phone) = self.bluetooth.state();
                json!({ "running": running || self.host().is_some_and(|host| host.pretends_bluetooth()), "phone": phone })
            }
            "symbols" => json!(self.identity.symbols(&BASE64_STANDARD.decode(text("nonce")?)?)),
            _ => return Err("unknown call".into()),
        })
    }

    /// Slow work, each on its own thread.
    fn run(&self, name: &str, args: &Value) -> Result<Value> {
        Ok(match name {
            "http" => self.client.send(args)?,
            // A synthetic host in a Rust test never contacts a real presenter.
            #[cfg(test)]
            "cueHttp" if self.synthetic => {
                super::lock(&self.cue_requests).push(args.clone());
                Value::Null
            }
            "cueHttp" => {
                cues::send(args)?;
                Value::Null
            }
            "hash" => json!(bcrypt::hash(args["password"].as_str().ok_or("missing password")?, 10)?),
            "verify" => {
                let text = |name: &str| args[name].as_str().unwrap_or_default();
                json!(bcrypt::verify(text("password"), text("hash")).unwrap_or(false))
            }
            "sleep" => {
                thread::sleep(Duration::from_millis(args["ms"].as_u64().unwrap_or(0).min(60_000)));
                Value::Null
            }
            "bluetooth-start" => match self.start_bluetooth() {
                Ok(()) => json!({ "ok": true }),
                Err(error) => {
                    // It is tried again every minute.
                    static SAID: Once = Once::new();
                    SAID.call_once(|| eprintln!("Bluetooth is not available: {error}"));
                    json!({ "ok": false })
                }
            },
            "bluetooth-stop" => {
                self.bluetooth.stop();
                Value::Null
            }
            _ => commands::run(name, args),
        })
    }
}

fn answer(result: Result<Value>) -> String {
    match result {
        Ok(value) => json!({ "ok": true, "value": value }),
        Err(_) => json!({ "ok": false }),
    }
    .to_string()
}

type Replies = Rc<RefCell<HashMap<u32, Reply>>>;

fn install<'js>(ctx: &Ctx<'js>, bridge: &Arc<Bridge>, replies: &Replies, queue: &Sender<Message>) -> rquickjs::Result<()> {
    let globals = ctx.globals();
    let app = rquickjs::Object::new(ctx.clone())?;
    let native = bridge.clone();
    app.set("call", Function::new(ctx.clone(), move |method: String, args: String| {
        answer(serde_json::from_str(&args).map_err(Into::into).and_then(|args| native.call(&method, &args)))
    })?)?;
    let (native, queue) = (bridge.clone(), queue.clone());
    app.set("start", Function::new(ctx.clone(), move |id: u32, name: String, args: String| {
        let (native, sender) = (native.clone(), queue.clone());
        let work = move || {
            let result = answer(serde_json::from_str(&args).map_err(Into::into).and_then(|args| native.run(&name, &args)));
            let _ = sender.send(Message::Finished { id, result });
        };
        if thread::Builder::new().name("host-work".into()).spawn(work).is_err() {
            let _ = queue.send(Message::Finished { id, result: answer(Err("no thread".into())) });
        }
    })?)?;
    let waiting = replies.clone();
    app.set("reply", Function::new(ctx.clone(), move |id: u32, result: Option<String>| {
        if let Some(reply) = waiting.borrow_mut().remove(&id) {
            reply(result);
        }
    })?)?;
    globals.set("__app", app)?;
    globals.set("TVNativeDemo", false)?;
    globals.set("TVNativeDesktop", true)?;
    globals.set("TVNativeLanguage", crate::i18n::language())?;
    ctx.eval::<(), _>(PRELUDE)?;
    let mut options = rquickjs::context::EvalOptions::default();
    options.strict = false;
    options.filename = Some("host.js".into());
    ctx.eval_with_options::<(), _>(BUNDLE, options)
}

/// Runs until Stop. `ready` hears whether the bundle started.
pub fn run(bridge: Arc<Bridge>, queue: Sender<Message>, messages: Receiver<Message>, ready: impl FnOnce(std::result::Result<(), String>)) {
    let runtime = match Runtime::new() {
        Ok(runtime) => runtime,
        Err(error) => return ready(Err(error.to_string())),
    };
    runtime.set_memory_limit(256 * 1024 * 1024);
    runtime.set_max_stack_size(1024 * 1024);
    let context = match Context::full(&runtime) {
        Ok(context) => context,
        Err(error) => return ready(Err(error.to_string())),
    };
    let replies = Replies::default();
    let started = context.with(|ctx| install(&ctx, &bridge, &replies, &queue).catch(&ctx).map_err(|error| error.to_string()));
    let failed = started.is_err();
    ready(started);
    if failed {
        return;
    }
    let mut last = 0u32;
    // Check on the host thread even when headless. After a long sleep or a
    // busy queue, the bundle needs one reading of the clock, not a backlog.
    let mut next_cue = Instant::now();
    loop {
        let now = Instant::now();
        let message = if now < next_cue {
            match messages.recv_timeout(next_cue - now) {
                Ok(message) => message,
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => break,
            }
        } else {
            Message::CueTick
        };
        let result = context.with(|ctx| {
            let result = match message {
                Message::CueTick => {
                    let result = ctx.globals().get("serviceTimerCueTick").and_then(|tick: Function| tick.call::<_, ()>(()));
                    next_cue = Instant::now() + Duration::from_millis(250);
                    result
                }
                Message::Call { function, argument, reply } => {
                    last = last.wrapping_add(1);
                    replies.borrow_mut().insert(last, reply);
                    ctx.globals().get("__begin").and_then(|begin: Function| begin.call::<_, ()>((last, function, argument)))
                }
                Message::Finished { id, result } => {
                    ctx.globals().get("__finished").and_then(|finished: Function| finished.call::<_, ()>((id, result)))
                }
                Message::Stop => return None,
            };
            // A job that throws stops the drain, so carry on with the rest.
            while ctx.drain_jobs().is_err() {}
            Some(result.catch(&ctx).is_ok())
        });
        match result {
            None => break,
            Some(true) => {}
            // The message holds no request, code or token.
            Some(false) => eprintln!("The kiosk host could not run a step."),
        }
    }
    // Whoever still waits hears that there is no answer.
    for (_, reply) in replies.borrow_mut().drain() {
        reply(None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cue_promises_follow_their_own_worker_results() {
        let runtime = Runtime::new().unwrap();
        let context = Context::full(&runtime).unwrap();
        context.with(|ctx| {
            ctx.eval::<(), _>("globalThis.calls = []; globalThis.__app = { start: (...args) => calls.push(args) };").unwrap();
            ctx.eval::<(), _>(PRELUDE).unwrap();
            ctx.eval::<(), _>(r#"
                globalThis.results = [];
                for (const method of ['PUT', 'DELETE']) {
                  TVNative.cueHttp('192.168.1.2', 1025, method, '/v1/stage/message', method === 'PUT' ? 'Ready' : '')
                    .then(() => results.push(method), () => results.push(method + ' failed'));
                }
            "#).unwrap();
            let calls = ctx.eval::<String, _>("JSON.stringify(calls)").unwrap();
            let calls: Value = serde_json::from_str(&calls).unwrap();
            assert_eq!(calls[0][1], "cueHttp");
            let request: Value = serde_json::from_str(calls[0][2].as_str().unwrap()).unwrap();
            assert_eq!(request, json!({ "address": "192.168.1.2", "port": 1025, "method": "PUT", "path": "/v1/stage/message", "body": "Ready" }));
            ctx.eval::<(), _>(r#"
                __finished(calls[1][0], '{"ok":false}');
                __finished(calls[0][0], '{"ok":true,"value":null}');
            "#).unwrap();
            ctx.drain_jobs().unwrap();
            assert_eq!(ctx.eval::<String, _>("results.join(',')").unwrap(), "DELETE failed,PUT");
        });
    }
}
