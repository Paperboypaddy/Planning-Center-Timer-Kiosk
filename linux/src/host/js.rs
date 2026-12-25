//! Runs the shared JavaScript host on its own thread. Everything goes through
//! one queue, so the bundle never sees two calls at once.
use super::{Result, commands, http::Client, identity::{Identity, hex, sha256}, storage::Storage};
use aws_lc_rs::{constant_time, rand};
use base64::{Engine, prelude::{BASE64_STANDARD, BASE64_URL_SAFE_NO_PAD}};
use rquickjs::{CatchResultExt, Context, Ctx, Function, Runtime};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    cell::RefCell,
    rc::Rc,
    sync::{Arc, mpsc::{Receiver, Sender}},
    thread,
    time::Duration,
};

const BUNDLE: &str = include_str!(concat!(env!("OUT_DIR"), "/host.js"));
const PRELUDE: &str = r#"(() => {
  const { call, start, reply } = globalThis.__app;
  delete globalThis.__app;
  const waiting = new Map();
  let last = 0;
  globalThis.TVNative = { call, run: (name, args) => new Promise(resolve => {
    waiting.set(last += 1, resolve);
    start(last, name, args);
  }) };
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
    Stop,
}

/// What the bundle can reach.
pub struct Bridge {
    pub storage: Storage,
    pub identity: Arc<Identity>,
    pub client: Client,
    pub device: Value,
    pub synthetic: bool,
}

fn random(count: usize) -> Result<Vec<u8>> {
    let mut bytes = vec![0; count];
    rand::fill(&mut bytes).map_err(|_| "no random numbers")?;
    Ok(bytes)
}

impl Bridge {
    /// Answers at once, on the host's thread.
    fn call(&self, method: &str, args: &Value) -> Result<Value> {
        let text = |name: &str| args[name].as_str().ok_or("missing text");
        Ok(match method {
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
            "symbols" => json!(self.identity.symbols(&BASE64_STANDARD.decode(text("nonce")?)?)),
            _ => return Err("unknown call".into()),
        })
    }

    /// Slow work, each on its own thread.
    fn run(&self, name: &str, args: &Value) -> Result<Value> {
        Ok(match name {
            "http" => self.client.send(args)?,
            "hash" => json!(bcrypt::hash(args["password"].as_str().ok_or("missing password")?, 10)?),
            "verify" => {
                let text = |name: &str| args[name].as_str().unwrap_or_default();
                json!(bcrypt::verify(text("password"), text("hash")).unwrap_or(false))
            }
            "sleep" => {
                thread::sleep(Duration::from_millis(args["ms"].as_u64().unwrap_or(0).min(60_000)));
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
    for message in messages {
        let result = context.with(|ctx| {
            let result = match message {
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
