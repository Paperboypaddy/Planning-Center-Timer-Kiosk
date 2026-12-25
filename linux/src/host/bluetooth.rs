//! A phone beside the kiosk reaches it over Bluetooth LE when there is no
//! network. BlueZ carries bytes only: the phone's normal pinned TLS connection
//! runs inside them. The format is in docs/NETWORK-SETUP.md.
use super::{Result, lock, server::{Open, Transport}};
use gtk::{
    gio::{self, DBusCallFlags, DBusConnection, DBusConnectionFlags, DBusMethodInvocation, DBusNodeInfo, DBusSignalFlags, DBusSignalRef},
    glib::{self, MainContext, MainLoop, Variant, VariantTy, prelude::*, variant::ObjectPath},
};
use std::{
    collections::{BTreeMap, HashMap, VecDeque},
    fs::File,
    io::{self, Read, Write},
    sync::{Arc, Condvar, Mutex, atomic::{AtomicUsize, Ordering}, mpsc},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

const OPEN: u8 = 1;
const DATA: u8 = 2;
const CLOSED: u8 = 3;
const SILENCE: Duration = Duration::from_secs(60);
/// More than a whole request. The host reads as fast as the radio brings it.
const WAITING: usize = 128 * 1024;
const CONNECTIONS: usize = 8;

type Notify = Box<dyn Fn(&[u8]) -> io::Result<()> + Send + Sync>;
type Serve = Arc<dyn Fn(Stream) + Send + Sync>;

/// The bytes a phone has sent on one connection.
#[derive(Default)]
struct Inbox {
    state: Mutex<(VecDeque<u8>, bool)>,
    changed: Condvar,
}
impl Inbox {
    fn end(&self) {
        lock(&self.state).1 = true;
        self.changed.notify_all();
    }
}

/// Values from and to one phone at a time, without anything of BlueZ.
struct Link {
    notify: Notify,
    serve: Serve,
    /// Held while a value is sent, so nothing old follows a new open.
    current: Mutex<Option<Arc<Inbox>>>,
    size: AtomicUsize,
    open: Arc<AtomicUsize>,
}

impl Link {
    fn new(notify: Notify, serve: Serve) -> Arc<Self> {
        Arc::new(Self { notify, serve, current: Mutex::default(), size: AtomicUsize::new(19), open: Arc::default() })
    }

    /// A notification has 3 bytes of its own, and ours starts with its kind.
    fn fit(&self, mtu: u16) {
        self.size.store(usize::from(mtu).clamp(23, 512) - 4, Ordering::Relaxed);
    }

    /// A value from the phone. False when it does not fit the format.
    fn receive(self: &Arc<Self>, value: &[u8]) -> bool {
        match value.split_first() {
            Some((&OPEN, [])) => self.connect(),
            Some((&DATA, data)) => {
                let Some(inbox) = lock(&self.current).clone() else { return true };
                let mut state = lock(&inbox.state);
                let fits = state.0.len() + data.len() <= WAITING;
                if fits {
                    state.0.extend(data);
                }
                drop(state);
                inbox.changed.notify_all();
                if !fits {
                    self.close(&inbox);
                }
            }
            Some((&CLOSED, [])) => self.end(),
            _ => return false,
        }
        true
    }

    fn connect(self: &Arc<Self>) {
        let inbox = Arc::new(Inbox::default());
        if let Some(old) = lock(&self.current).replace(inbox.clone()) {
            old.end();
        }
        let stream = Stream { link: self.clone(), inbox: inbox.clone(), deadline: None };
        let started = Open::below(&self.open, CONNECTIONS).is_some_and(|guard| {
            thread::Builder::new().name("host-bluetooth-phone".into()).spawn(move || {
                let _guard = guard;
                (stream.link.serve.clone())(stream);
            }).is_ok()
        });
        if !started {
            self.close(&inbox);
        }
    }

    /// The phone went away or closed the connection itself.
    fn end(&self) {
        if let Some(inbox) = lock(&self.current).take() {
            inbox.end();
        }
    }

    /// The kiosk closes this connection, unless the phone already has a new one.
    fn close(&self, inbox: &Arc<Inbox>) {
        let mut current = lock(&self.current);
        if current.as_ref().is_some_and(|now| Arc::ptr_eq(now, inbox)) {
            let _ = (self.notify)(&[CLOSED]);
            *current = None;
        }
        inbox.end();
    }
}

/// One connection, for the same TLS code as a network socket.
pub struct Stream {
    link: Arc<Link>,
    inbox: Arc<Inbox>,
    deadline: Option<Instant>,
}
impl Read for Stream {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let mut state = lock(&self.inbox.state);
        while state.0.is_empty() && !state.1 {
            let left = self.deadline.map_or(SILENCE, |deadline| deadline.saturating_duration_since(Instant::now()));
            if left.is_zero() {
                return Err(io::ErrorKind::TimedOut.into());
            }
            state = self.inbox.changed.wait_timeout(state, left).unwrap_or_else(|poisoned| poisoned.into_inner()).0;
        }
        state.0.read(buffer)
    }
}
impl Write for Stream {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let count = bytes.len().min(self.link.size.load(Ordering::Relaxed));
        let current = lock(&self.link.current);
        if !current.as_ref().is_some_and(|now| Arc::ptr_eq(now, &self.inbox)) {
            return Err(io::ErrorKind::BrokenPipe.into());
        }
        (self.link.notify)(&[&[DATA], &bytes[..count]].concat())?;
        Ok(count)
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
impl Transport for Stream {
    fn limit(&mut self, left: Duration) -> io::Result<()> {
        self.deadline = Some(Instant::now() + left);
        Ok(())
    }
}
impl Drop for Stream {
    fn drop(&mut self) {
        self.link.close(&self.inbox);
    }
}

/// Who is connected. A device that only connected may be a keyboard, so it is
/// not the phone until it writes.
#[derive(Default)]
struct Guests {
    heard: HashMap<String, Instant>,
    phone: Option<String>,
}

const BLUEZ: &str = "org.bluez";
const ADAPTER: &str = "org.bluez.Adapter1";
const DEVICE: &str = "org.bluez.Device1";
const ADVERTISING: &str = "org.bluez.LEAdvertisingManager1";
const GATT: &str = "org.bluez.GattManager1";
const CHARACTERISTIC: &str = "org.bluez.GattCharacteristic1";
const PROPERTIES: &str = "org.freedesktop.DBus.Properties";
const OBJECTS: &str = "org.freedesktop.DBus.ObjectManager";
const SERVICE: &str = "7b1e0001-5c1d-4e0b-9d0e-6b5f2f3a7c10";
const TO_KIOSK: &str = "7b1e0002-5c1d-4e0b-9d0e-6b5f2f3a7c10";
const TO_PHONE: &str = "7b1e0003-5c1d-4e0b-9d0e-6b5f2f3a7c10";
const ROOT: &str = "/org/servicetimer";
const XML: &str = r#"<node>
<interface name="org.freedesktop.DBus.ObjectManager">
  <method name="GetManagedObjects"><arg type="a{oa{sa{sv}}}" direction="out"/></method>
</interface>
<interface name="org.bluez.GattService1">
  <property name="UUID" type="s" access="read"/><property name="Primary" type="b" access="read"/>
</interface>
<interface name="org.bluez.GattCharacteristic1">
  <method name="WriteValue"><arg type="ay" direction="in"/><arg type="a{sv}" direction="in"/></method>
  <method name="StartNotify"/><method name="StopNotify"/>
  <property name="UUID" type="s" access="read"/><property name="Service" type="o" access="read"/>
  <property name="Flags" type="as" access="read"/>
</interface>
<interface name="org.bluez.LEAdvertisement1">
  <method name="Release"/>
  <property name="Type" type="s" access="read"/><property name="ServiceUUIDs" type="as" access="read"/>
  <property name="LocalName" type="s" access="read"/><property name="Discoverable" type="b" access="read"/>
</interface>
</node>"#;

type Properties = BTreeMap<String, Variant>;
type Interfaces = BTreeMap<String, Properties>;
type Objects = BTreeMap<ObjectPath, Interfaces>;

fn properties<const N: usize>(list: [(&str, Variant); N]) -> Properties {
    list.map(|(name, value)| (name.into(), value)).into()
}
fn path(tail: &str) -> ObjectPath {
    format!("{ROOT}{tail}").try_into().expect("a valid path")
}

/// Everything that BlueZ reads from this app.
fn objects(name: &str) -> Vec<(ObjectPath, &'static str, Properties)> {
    let characteristic = |uuid: &str, flag: &str| properties([
        ("UUID", uuid.to_variant()), ("Service", path("/service").to_variant()), ("Flags", [flag].as_slice().to_variant()),
    ]);
    vec![
        (path("/service"), "org.bluez.GattService1", properties([("UUID", SERVICE.to_variant()), ("Primary", true.to_variant())])),
        (path("/service/write"), CHARACTERISTIC, characteristic(TO_KIOSK, "write")),
        (path("/service/notify"), CHARACTERISTIC, characteristic(TO_PHONE, "notify")),
        (path("/advertisement"), "org.bluez.LEAdvertisement1", properties([
            ("Type", "peripheral".to_variant()), ("ServiceUUIDs", [SERVICE].as_slice().to_variant()),
            ("LocalName", name.to_variant()), ("Discoverable", true.to_variant()),
        ])),
    ]
}

/// Bluetooth is often switched off in the kernel until someone turns it on.
/// The user who sits at the computer may do that.
fn unblock() -> io::Result<()> {
    const BLUETOOTH: u8 = 2;
    const CHANGE_ALL: u8 = 3;
    File::options().write(true).open("/dev/rfkill")?.write_all(&[0, 0, 0, 0, BLUETOOTH, CHANGE_ALL, 0, 0])
}

struct Bluez(DBusConnection);
impl Bluez {
    fn call(&self, object: &str, interface: &str, method: &str, values: Option<Variant>) -> std::result::Result<Variant, glib::Error> {
        self.0.call_sync(Some(BLUEZ), object, interface, method, values.as_ref(), None, DBusCallFlags::NO_AUTO_START, 5000, gio::Cancellable::NONE)
    }
    fn adapter(&self) -> Result<String> {
        let found = self.call("/", OBJECTS, "GetManagedObjects", None)?.try_child_value(0).and_then(|value| value.get::<Objects>());
        let usable = |interfaces: &Interfaces| [ADAPTER, ADVERTISING, GATT].iter().all(|name| interfaces.contains_key(*name));
        let adapter = found.unwrap_or_default().into_iter().find(|(_, interfaces)| usable(interfaces));
        Ok(adapter.ok_or("no Bluetooth LE adapter")?.0.into())
    }
    fn power(&self, adapter: &str) -> Result<()> {
        let on = || self.call(adapter, PROPERTIES, "Set", Some((ADAPTER, "Powered", true.to_variant()).to_variant()));
        if on().is_err() {
            unblock()?;
            // The kernel and BlueZ need a moment to notice.
            thread::sleep(Duration::from_secs(1));
            on()?;
        }
        Ok(())
    }
}

/// Serves until `stop`, or until BlueZ or its adapter goes away.
fn peripheral(name: &str, serve: Serve, guests: &Arc<Mutex<Guests>>, started: &mpsc::Sender<Result<MainLoop>>) -> Result<()> {
    let address = gio::dbus_address_get_for_bus_sync(gio::BusType::System, gio::Cancellable::NONE)?;
    let flags = DBusConnectionFlags::AUTHENTICATION_CLIENT | DBusConnectionFlags::MESSAGE_BUS_CONNECTION;
    let bus = DBusConnection::for_address_sync(&address, flags, None, gio::Cancellable::NONE)?;
    bus.set_exit_on_close(false);
    let bluez = Bluez(bus.clone());
    let adapter = bluez.adapter()?;
    bluez.power(&adapter)?;

    let context = MainContext::thread_default().ok_or("no main context")?;
    // Counts as running from here, so an early end is not lost.
    let main_loop = MainLoop::new(Some(&context), true);
    let sender = bus.clone();
    let link = Link::new(Box::new(move |value| {
        let changed = (CHARACTERISTIC, properties([("Value", value.to_variant())]), Vec::<String>::new());
        sender.emit_signal(Some(BLUEZ), &path("/service/notify"), PROPERTIES, "PropertiesChanged", Some(&changed.to_variant())).map_err(io::Error::other)
    }), serve);

    let objects = objects(name);
    let info = DBusNodeInfo::for_xml(XML)?;
    let interface = |name: &str| info.lookup_interface(name).ok_or("unknown interface");
    let mut registered = Vec::new();
    for (object, name, values) in objects.clone() {
        let (link, guests, end) = (link.clone(), guests.clone(), main_loop.clone());
        registered.push(bus.register_object(&object, &interface(name)?)
            .method_call(move |_, sender, _, _, method, values, call| match method {
                "Release" => {
                    end.quit();
                    call.return_value(None);
                }
                "WriteValue" => write(&link, &guests, sender, &values, call),
                _ => call.return_value(None),
            })
            .property(move |_, _, _, _, name| values[name].clone())
            .build()?);
    }
    let mut managed = Objects::new();
    for (object, name, values) in objects.into_iter().filter(|(_, name, _)| name.contains("Gatt")) {
        managed.entry(object).or_default().insert(name.into(), values);
    }
    let managed = (managed,).to_variant();
    registered.push(bus.register_object(ROOT, &interface(OBJECTS)?)
        .method_call(move |_, _, _, _, _, _, call| call.return_value(Some(&managed))).build()?);

    let gone = {
        let (end, link, guests, adapter) = (main_loop.clone(), link.clone(), guests.clone(), adapter.clone());
        move |signal: DBusSignalRef<'_>| match signal.signal_name {
            "NameOwnerChanged" => end.quit(),
            "InterfacesRemoved" if signal.parameters.try_child_get::<ObjectPath>(0).ok().flatten().as_deref() == Some(adapter.as_str()) => end.quit(),
            "PropertiesChanged" => {
                let Some((interface, values, _)) = signal.parameters.get::<(String, Properties, Vec<String>)>() else { return };
                let value = |name: &str| values.get(name).and_then(Variant::get::<bool>);
                match (interface.as_str(), value("Powered"), value("Connected")) {
                    (ADAPTER, Some(false), _) if signal.object_path == adapter => end.quit(),
                    (DEVICE, _, Some(true)) => drop(lock(&guests).heard.insert(signal.object_path.into(), Instant::now())),
                    (DEVICE, _, Some(false)) => forget(&link, &guests, signal.object_path),
                    _ => {}
                }
            }
            _ => {}
        }
    };
    let watch = |sender, interface, member, arg0| {
        bus.subscribe_to_signal(Some(sender), Some(interface), Some(member), None, arg0, DBusSignalFlags::NONE, gone.clone())
    };
    let _signals = [
        watch("org.freedesktop.DBus", "org.freedesktop.DBus", "NameOwnerChanged", Some(BLUEZ)),
        watch(BLUEZ, OBJECTS, "InterfacesRemoved", None),
        watch(BLUEZ, PROPERTIES, "PropertiesChanged", None),
    ];
    let quiet = {
        let (bluez, link, guests) = (Bluez(bus.clone()), link.clone(), guests.clone());
        glib::timeout_source_new(Duration::from_secs(5), Some("bluetooth-silence"), glib::Priority::DEFAULT, move || {
            let silent: Vec<_> = lock(&guests).heard.iter().filter(|(_, at)| at.elapsed() >= SILENCE).map(|(device, _)| device.clone()).collect();
            for device in silent {
                forget(&link, &guests, &device);
                // A keyboard or a speaker belongs to this computer.
                let paired = bluez.call(&device, PROPERTIES, "Get", Some((DEVICE, "Paired").to_variant())).ok()
                    .and_then(|value| value.get::<(Variant,)>()).and_then(|(value,)| value.get::<bool>());
                if paired == Some(false) {
                    let _ = bluez.call(&device, DEVICE, "Disconnect", None);
                }
            }
            glib::ControlFlow::Continue
        })
    };
    quiet.attach(Some(&context));

    // BlueZ reads the objects above before it answers, so the loop must run.
    let ask = |interface: &'static str, method: &'static str, object: ObjectPath| {
        bus.call_future(Some(BLUEZ), &adapter, interface, method, Some(&(object, Properties::new()).to_variant()), None, DBusCallFlags::NO_AUTO_START, 10_000)
    };
    let ready = context.block_on(async {
        ask(GATT, "RegisterApplication", path("")).await?;
        ask(ADVERTISING, "RegisterAdvertisement", path("/advertisement")).await
    });
    if ready.is_ok() && started.send(Ok(main_loop.clone())).is_ok() {
        while main_loop.is_running() {
            context.iteration(true);
        }
    }

    quiet.destroy();
    link.end();
    for id in registered {
        let _ = bus.unregister_object(id);
    }
    // BlueZ stops the advertisement and drops the service with the connection.
    let _ = bus.close_sync(gio::Cancellable::NONE);
    ready?;
    Ok(())
}

fn forget(link: &Link, guests: &Mutex<Guests>, device: &str) {
    let mut guests = lock(guests);
    guests.heard.remove(device);
    if guests.phone.as_deref() == Some(device) {
        guests.phone = None;
        link.end();
    }
}

fn write(link: &Arc<Link>, guests: &Mutex<Guests>, sender: Option<&str>, values: &Variant, call: DBusMethodInvocation) {
    let refuse = |message| call.return_error(gio::DBusError::AccessDenied, message);
    let Some((value, options)) = values.get::<(Vec<u8>, Properties)>() else { return refuse("Invalid value.") };
    let device = options.get("device").and_then(Variant::get::<ObjectPath>);
    let Some(device) = device.filter(|_| sender.is_some() && value.len() <= 512) else { return refuse("Invalid value.") };
    // Part of a longer value. Everything here fits in one.
    if options.get("offset").and_then(Variant::get::<u16>).unwrap_or(0) != 0 {
        return refuse("Invalid value.");
    }
    {
        let mut guests = lock(guests);
        if guests.phone.as_deref().is_some_and(|phone| phone != &*device) {
            return refuse("Another phone is connected.");
        }
        guests.heard.insert(device.to_string(), Instant::now());
        guests.phone = Some(device.into());
    }
    if let Some(mtu) = options.get("mtu").and_then(Variant::get::<u16>) {
        link.fit(mtu);
    }
    if link.receive(&value) { call.return_value(None) } else { refuse("Invalid value.") }
}

struct Running {
    main_loop: MainLoop,
    thread: JoinHandle<()>,
    guests: Arc<Mutex<Guests>>,
}

/// The kiosk's Bluetooth peripheral, while it is on.
#[derive(Default)]
pub struct Bluetooth(Mutex<Option<Running>>);

impl Bluetooth {
    /// Whether it runs, and whether a phone uses it.
    pub fn state(&self) -> (bool, bool) {
        lock(&self.0).as_ref().filter(|running| !running.thread.is_finished())
            .map_or((false, false), |running| (true, lock(&running.guests).phone.is_some()))
    }

    /// `serve` gets every connection a phone opens, on its own thread.
    pub fn start(&self, name: String, serve: impl Fn(Stream) + Send + Sync + 'static) -> Result<()> {
        self.stop();
        let (sender, started) = mpsc::channel();
        let guests = Arc::<Mutex<Guests>>::default();
        let theirs = guests.clone();
        let thread = thread::Builder::new().name("host-bluetooth".into()).spawn(move || {
            let work = || peripheral(&name, Arc::new(serve), &theirs, &sender);
            if let Err(error) = MainContext::new().with_thread_default(work).unwrap_or_else(|error| Err(error.into())) {
                let _ = sender.send(Err(error));
            }
        })?;
        let main_loop = started.recv_timeout(Duration::from_secs(40))??;
        *lock(&self.0) = Some(Running { main_loop, thread, guests });
        Ok(())
    }

    pub fn stop(&self) {
        if let Some(running) = lock(&self.0).take() {
            running.main_loop.quit();
            let _ = running.thread.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::{identity::Identity, server, tests::folder};
    use serde_json::json;
    use std::sync::mpsc::Receiver;

    /// A link whose notifications arrive in a channel.
    fn link(serve: impl Fn(Stream) + Send + Sync + 'static) -> (Arc<Link>, Receiver<Vec<u8>>) {
        let (sender, values) = mpsc::channel();
        (Link::new(Box::new(move |value| sender.send(value.to_vec()).map_err(io::Error::other)), Arc::new(serve)), values)
    }
    fn next(values: &Receiver<Vec<u8>>) -> Vec<u8> {
        values.recv_timeout(Duration::from_secs(10)).unwrap()
    }
    /// Answers with everything it got, in capitals, after a full stop.
    fn echo(mut stream: Stream) {
        let mut got = Vec::new();
        let mut byte = [0];
        while matches!(stream.read(&mut byte), Ok(1)) {
            got.extend(byte);
            if byte[0] == b'.' {
                let _ = stream.write_all(&got.to_ascii_uppercase());
                return;
            }
        }
    }

    #[test]
    fn values_are_joined_and_answers_are_split_to_fit() {
        let (link, values) = link(echo);
        assert!(link.receive(b"\x02ignored before an open"));
        link.receive(&[OPEN]);
        for part in [&b"\x02abcdefghijklmn"[..], b"\x02", b"\x02opqrstuvwxyz."] {
            assert!(link.receive(part));
        }
        assert_eq!(next(&values), b"\x02ABCDEFGHIJKLMNOPQRS");
        assert_eq!(next(&values), b"\x02TUVWXYZ.");
        assert_eq!(next(&values), [CLOSED]);
        // A larger MTU carries more, up to the largest value there is.
        for (mtu, longest) in [(0, 20), (185, 182), (517, 509), (u16::MAX, 509)] {
            link.fit(mtu);
            link.receive(&[OPEN]);
            for _ in 0..3 {
                link.receive(&[&[DATA], [b'a'; 300].as_slice()].concat());
            }
            link.receive(b"\x02.");
            let first = next(&values);
            assert_eq!(first.len(), longest, "{mtu}");
            let mut all = first.len() - 1;
            loop {
                let value = next(&values);
                if value == [CLOSED] { break }
                all += value.len() - 1;
            }
            assert_eq!(all, 901);
        }
    }

    #[test]
    fn a_new_open_ends_the_old_connection() {
        let (told, ended) = mpsc::channel();
        let (link, values) = link(move |mut stream| {
            let mut byte = [0];
            stream.read_exact(&mut byte).unwrap();
            if byte[0] == b'2' {
                return stream.write_all(b"second").unwrap();
            }
            // The first one waits for more, hears that it ended, and cannot write.
            assert_eq!(stream.read(&mut byte).unwrap(), 0);
            told.send(stream.write(b"late").is_err()).unwrap();
        });
        link.receive(&[OPEN]);
        link.receive(b"\x021");
        link.receive(&[OPEN]);
        link.receive(b"\x022");
        assert!(ended.recv_timeout(Duration::from_secs(10)).unwrap());
        assert_eq!(next(&values), b"\x02second");
        assert_eq!(next(&values), [CLOSED]);
        assert!(values.try_recv().is_err(), "the old connection must not say that it closed");
    }

    #[test]
    fn a_phone_that_leaves_or_sends_nonsense() {
        let (told, ended) = mpsc::channel();
        let (link, values) = link(move |mut stream| {
            stream.limit(Duration::from_millis(300)).unwrap();
            let result = stream.read(&mut [0; 8]).map_err(|error| error.kind());
            told.send(result).unwrap();
            // Reads nothing more, so what the phone sends piles up.
            thread::sleep(Duration::from_millis(500));
        });
        let ended = || ended.recv_timeout(Duration::from_secs(10)).unwrap();
        for closes in [true, false] {
            link.receive(&[OPEN]);
            if closes { link.receive(&[CLOSED]); } else { link.end(); }
            assert_eq!(ended(), Ok(0));
        }
        // Silent for too long.
        link.receive(&[OPEN]);
        assert_eq!(ended(), Err(io::ErrorKind::TimedOut));
        assert_eq!(next(&values), [CLOSED]);
        // Unknown kinds, and kinds with data they cannot have.
        for value in [&[][..], &[0], &[4, 1], &[OPEN, 1], &[CLOSED, 1]] {
            assert!(!link.receive(value), "{value:?}");
        }
        // More than any request.
        link.receive(&[OPEN]);
        for _ in 0..=WAITING / 500 + 1 {
            link.receive(&[&[DATA], [0; 500].as_slice()].concat());
        }
        assert_eq!(next(&values), [CLOSED]);
        assert!(lock(&link.current).is_none());
    }

    #[test]
    fn only_so_many_connections_at_once() {
        let gate = Arc::new(Mutex::new(()));
        let theirs = gate.clone();
        let (link, values) = link(move |_stream| drop(lock(&theirs)));
        let closed = lock(&gate);
        for _ in 0..CONNECTIONS {
            link.receive(&[OPEN]);
        }
        assert!(values.try_recv().is_err());
        link.receive(&[OPEN]);
        assert_eq!(next(&values), [CLOSED]);
        drop(closed);
    }

    /// The phone's end: a stream made of values, as the app's own bridge does it.
    struct Phone {
        link: Arc<Link>,
        values: Receiver<Vec<u8>>,
        waiting: VecDeque<u8>,
    }
    impl Read for Phone {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            while self.waiting.is_empty() {
                match next(&self.values).split_first() {
                    Some((&DATA, data)) => self.waiting.extend(data),
                    _ => return Ok(0),
                }
            }
            self.waiting.read(buffer)
        }
    }
    impl Write for Phone {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            let count = bytes.len().min(19);
            self.link.receive(&[&[DATA], &bytes[..count]].concat());
            Ok(count)
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn the_same_tls_and_limits_as_on_the_network() {
        let identity = Arc::new(Identity::load(&folder("bluetooth")).unwrap());
        let (link, values) = link(move |stream| {
            let _ = server::serve(stream, "bluetooth", "bluetooth", &identity, |request, _| {
                (200, json!({ "via": request["via"], "peer": request["peer"], "sent": request["headers"]["via"], "long": "x".repeat(40_000) }), None)
            });
        });
        let mut phone = Phone { link, values, waiting: VecDeque::new() };
        let mut ask = |request: &str| {
            phone.link.receive(&[OPEN]);
            // What came before the open was confirmed belongs to the last one.
            while phone.values.try_recv().is_ok() {}
            phone.waiting.clear();
            let mut tls = server::tests::client(&mut phone);
            tls.write_all(request.as_bytes()).unwrap();
            let mut reply = String::new();
            tls.read_to_string(&mut reply).unwrap();
            reply
        };
        let reply = ask("GET /api/network HTTP/1.1\r\nVia: network\r\n\r\n");
        let body: serde_json::Value = serde_json::from_str(reply.split_once("\r\n\r\n").unwrap().1).unwrap();
        assert_eq!((&body["via"], &body["peer"], &body["sent"]), (&json!("bluetooth"), &json!("bluetooth"), &json!("network")));
        assert_eq!(body["long"].as_str().unwrap().len(), 40_000);
        assert!(ask("POST /api/network/join HTTP/1.1\r\nContent-Length: 65537\r\n\r\n").starts_with("HTTP/1.1 400"));
        assert!(ask("GET /index.html HTTP/1.1\r\n\r\n").starts_with("HTTP/1.1 400"));
    }
}
