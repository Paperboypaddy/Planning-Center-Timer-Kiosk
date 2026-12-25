//! Pinned TLS connections from phones, TVs and remotes, over the network or over
//! Bluetooth. One request each, only below /api, with the same limits as
//! apple/Host/HostRuntime.swift.
use super::{Answer, Host, identity::Identity};
use serde_json::{Map, Value, json};
use std::{
    collections::HashMap,
    io::{self, Read, Write},
    net::{IpAddr, Shutdown, TcpListener, TcpStream},
    sync::{Arc, Mutex, PoisonError, Weak, atomic::{AtomicUsize, Ordering}},
    thread,
    time::{Duration, Instant},
};

const CONNECTION: Duration = Duration::from_secs(50);
/// A network client must have sent its whole request by then. Bluetooth is slower.
const REQUEST: Duration = Duration::from_secs(15);
const CONNECTIONS: usize = 64;
/// One device must not be able to use them all.
const PER_PEER: usize = 16;
const TOTAL: usize = 80_000;
const HEADERS: usize = 16_384;
const BODY: usize = 65_536;

/// What carries a connection.
pub trait Transport: Read + Write {
    /// How long the next read or write may take.
    fn limit(&mut self, left: Duration) -> io::Result<()>;
    /// Everything is written.
    fn finish(&mut self) -> io::Result<()> {
        Ok(())
    }
}
impl Transport for TcpStream {
    fn limit(&mut self, left: Duration) -> io::Result<()> {
        self.set_read_timeout(Some(left))?;
        self.set_write_timeout(Some(left))
    }
    fn finish(&mut self) -> io::Result<()> {
        self.shutdown(Shutdown::Write)
    }
}

/// Gives up when the whole connection has taken too long.
struct Timed<S> {
    stream: S,
    deadline: Instant,
}
impl<S: Transport> Timed<S> {
    fn left(&self) -> io::Result<Duration> {
        match self.deadline.checked_duration_since(Instant::now()) {
            Some(left) if !left.is_zero() => Ok(left),
            _ => Err(io::ErrorKind::TimedOut.into()),
        }
    }
}
impl<S: Transport> Read for Timed<S> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        self.stream.limit(self.left()?)?;
        self.stream.read(buffer)
    }
}
impl<S: Transport> Write for Timed<S> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.stream.limit(self.left()?)?;
        self.stream.write(bytes)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.stream.flush()
    }
}

enum Request {
    /// Nothing can change before there are this many bytes.
    Incomplete(usize),
    Refused(u16, &'static str),
    Ready(Value),
}

fn decode(text: &str, form: bool) -> Option<String> {
    let mut out = Vec::with_capacity(text.len());
    let mut bytes = text.bytes();
    while let Some(byte) = bytes.next() {
        out.push(match byte {
            b'%' => {
                let digit = |byte: Option<u8>| char::from(byte?).to_digit(16);
                (digit(bytes.next())? * 16 + digit(bytes.next())?) as u8
            }
            b'+' if form => b' ',
            other => other,
        });
    }
    String::from_utf8(out).ok()
}

fn parse(bytes: &[u8], peer: &str) -> Request {
    const INVALID: Request = Request::Refused(400, "Invalid request.");
    const INVALID_HEADERS: Request = Request::Refused(400, "Invalid request headers.");
    if bytes.len() > TOTAL {
        return Request::Refused(413, "Request too large.");
    }
    let Some(end) = bytes.windows(4).position(|window| window == b"\r\n\r\n") else {
        return if bytes.len() > HEADERS { INVALID_HEADERS } else { Request::Incomplete(bytes.len() + 1) };
    };
    let Some(head) = std::str::from_utf8(&bytes[..end]).ok().filter(|_| end <= HEADERS) else { return INVALID };
    let mut lines = head.split("\r\n");
    let first: Vec<_> = lines.next().unwrap_or_default().split(' ').collect();
    let [method @ ("GET" | "POST" | "DELETE"), target, "HTTP/1.1"] = first[..] else { return INVALID };
    let (path, query_text) = target.split_once('?').unwrap_or((target, ""));
    let Some(path) = decode(path, false).filter(|path| path.starts_with("/api/") && !target.contains('#')) else { return INVALID };
    let mut query = Map::new();
    for pair in query_text.split('&').filter(|pair| !pair.is_empty()) {
        let (name, value) = pair.split_once('=').unwrap_or((pair, ""));
        let (Some(name), Some(value)) = (decode(name, true), decode(value, true)) else { return INVALID };
        query.entry(name).or_insert(value.into());
    }
    let mut headers = Map::new();
    for line in lines {
        let Some((name, value)) = line.split_once(':').filter(|(name, _)| !name.is_empty()) else { return INVALID_HEADERS };
        if headers.insert(name.to_ascii_lowercase(), value.trim_matches([' ', '\t']).into()).is_some() {
            return INVALID_HEADERS;
        }
    }
    let length = match headers.get("content-length").and_then(Value::as_str) {
        Some(text) if text.bytes().all(|byte| byte.is_ascii_digit()) => text.parse().ok(),
        Some(_) => None,
        None => (method != "POST").then_some(0usize),
    };
    let Some(length) = length.filter(|length| *length <= BODY && !headers.contains_key("transfer-encoding")) else {
        return Request::Refused(400, "Invalid request body.");
    };
    let start = end + 4;
    let Some(body) = bytes.get(start..start + length) else { return Request::Incomplete(start + length) };
    let body = match serde_json::from_slice(body) {
        _ if length == 0 => Value::Null,
        Ok(body @ Value::Object(_)) => body,
        _ => return Request::Refused(400, "Invalid JSON."),
    };
    Request::Ready(json!({ "method": method, "path": path, "headers": headers, "body": body, "peer": peer, "query": query }))
}

fn response(status: u16, body: &Value, headers: Option<&Map<String, Value>>) -> Vec<u8> {
    let body = body.to_string();
    let word = if status < 400 { "OK" } else { "Error" };
    let mut head = format!(
        "HTTP/1.1 {status} {word}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
        body.len()
    );
    for (name, value) in headers.into_iter().flatten() {
        if let Some(value) = value.as_str().filter(|value| !value.contains(['\r', '\n']) && !name.contains(['\r', '\n'])) {
            head += &format!("{name}: {value}\r\n");
        }
    }
    (head + "\r\n" + &body).into_bytes()
}

/// `via` says what carried the request. Nothing in the request can change it.
pub fn serve(stream: impl Transport, peer: &str, via: &str, identity: &Identity, answer: impl FnOnce(Value, Duration) -> Answer) -> io::Result<()> {
    let started = Instant::now();
    let mut stream = Timed { stream, deadline: started + if via == "network" { REQUEST } else { CONNECTION } };
    let mut acceptor = rustls::server::Acceptor::default();
    let accepted = loop {
        if acceptor.read_tls(&mut stream)? == 0 {
            return Ok(());
        }
        match acceptor.accept() {
            Ok(Some(accepted)) => break accepted,
            Ok(None) => {}
            Err((_, mut alert)) => return alert.write_all(&mut stream),
        }
    };
    let config = identity.config(&accepted.client_hello());
    let connection = match accepted.into_connection(config) {
        Ok(connection) => connection,
        Err((_, mut alert)) => return alert.write_all(&mut stream),
    };
    let mut tls = rustls::StreamOwned::new(connection, stream);

    let mut bytes = Vec::new();
    let mut chunk = [0; 8192];
    let mut needed = 0;
    let (status, body, headers) = loop {
        if bytes.len() >= needed {
            match parse(&bytes, peer) {
                Request::Incomplete(length) => needed = length,
                Request::Refused(status, message) => break (status, json!({ "error": message }), None),
                Request::Ready(mut request) => {
                    request["via"] = via.into();
                    tls.sock.deadline = started + CONNECTION;
                    break answer(request, tls.sock.left()?);
                }
            }
        }
        match tls.read(&mut chunk)? {
            0 => return Ok(()),
            count => bytes.extend_from_slice(&chunk[..count]),
        }
    };
    tls.write_all(&response(status, &body, headers.as_ref()))?;
    tls.conn.send_close_notify();
    tls.flush()?;
    tls.sock.stream.finish()
}

/// Accepts connections until the host is gone.
pub fn listen(listener: TcpListener, host: Weak<Host>, identity: Arc<Identity>) -> io::Result<()> {
    let open = Peers::default();
    thread::Builder::new().name("host-listener".into()).spawn(move || {
        for stream in listener.incoming() {
            if host.strong_count() == 0 {
                return;
            }
            let Ok(stream) = stream else {
                // For example too many open files. Let some connections end.
                thread::sleep(Duration::from_millis(200));
                continue;
            };
            let Ok(peer) = stream.peer_addr().map(|address| address.ip().to_canonical()) else { continue };
            let Some(guard) = Visit::from(&open, peer) else { continue };
            let (host, identity) = (host.clone(), identity.clone());
            let _ = thread::Builder::new().name("host-connection".into()).spawn(move || {
                let _guard = guard;
                let _ = stream.set_nodelay(true);
                let _ = serve(stream, &peer.to_string(), "network", &identity, answer(&host));
            });
        }
    })?;
    Ok(())
}

/// Hands a request to the bundle.
pub fn answer(host: &Weak<Host>) -> impl FnOnce(Value, Duration) -> Answer {
    move |request, left| match host.upgrade() {
        Some(host) => host.dispatch(&request, left),
        None => (503, json!({ "error": super::STARTING }), None),
    }
}

type Peers = Arc<Mutex<HashMap<IpAddr, usize>>>;

/// One of the connections that may be open at the same time.
pub struct Open(Arc<AtomicUsize>);
impl Open {
    pub fn below(open: &Arc<AtomicUsize>, limit: usize) -> Option<Self> {
        // The guard also takes itself off again when there are too many.
        let guard = Self(open.clone());
        (open.fetch_add(1, Ordering::AcqRel) < limit).then_some(guard)
    }
}
impl Drop for Open {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

/// The same over the network, where one device may only have some of them.
struct Visit(Peers, IpAddr);
impl Visit {
    fn from(open: &Peers, peer: IpAddr) -> Option<Self> {
        let mut peers = open.lock().unwrap_or_else(PoisonError::into_inner);
        if peers.values().sum::<usize>() >= CONNECTIONS || peers.get(&peer).is_some_and(|count| *count >= PER_PEER) {
            return None;
        }
        *peers.entry(peer).or_default() += 1;
        Some(Self(open.clone(), peer))
    }
}
impl Drop for Visit {
    fn drop(&mut self) {
        let mut peers = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(count) = peers.get_mut(&self.1) {
            *count -= 1;
            if *count == 0 {
                peers.remove(&self.1);
            }
        }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::host::tests::folder;
    use rustls::{
        ClientConfig, ClientConnection, NamedGroup, SignatureScheme, StreamOwned, SupportedProtocolVersion,
        client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
        crypto::{CryptoProvider, aws_lc_rs},
        pki_types::{CertificateDer, ServerName, UnixTime},
    };

    fn refused(request: &str) -> (u16, &'static str) {
        match parse(request.as_bytes(), "192.0.2.1") {
            Request::Refused(status, message) => (status, message),
            Request::Incomplete(_) => (0, "incomplete"),
            Request::Ready(_) => (200, "ready"),
        }
    }

    #[test]
    fn requests_are_read_like_the_other_kiosks_do() {
        let Request::Ready(request) = parse(
            b"POST /api/timer%2Fplan?id=a+b&id=c&x HTTP/1.1\r\nHost: kiosk\r\nCookie:  a=b \r\nContent-Length: 8\r\n\r\n{\"a\": 1}", "192.0.2.1",
        ) else { panic!("not accepted") };
        assert_eq!(request, json!({ "method": "POST", "path": "/api/timer/plan", "query": { "id": "a b", "x": "" }, "body": { "a": 1 },
            "peer": "192.0.2.1", "headers": { "host": "kiosk", "cookie": "a=b", "content-length": "8" } }));
        assert_eq!(refused("GET /api/state HTTP/1.1\r\n\r\n").0, 200);
        assert_eq!(refused("GET /api/state HTTP/1.1\r\nHost: k\r\n").1, "incomplete");
        assert_eq!(refused("POST /api/x HTTP/1.1\r\nContent-Length: 5\r\n\r\n{").1, "incomplete");
    }

    #[test]
    fn anything_else_is_refused() {
        for line in ["GET / HTTP/1.1", "GET /index.html HTTP/1.1", "GET https://kiosk/api/state HTTP/1.1", "PUT /api/x HTTP/1.1",
            "GET /api/x HTTP/1.0", "GET  /api/x HTTP/1.1", "GET /api/%zz HTTP/1.1", "GET /api/x#y HTTP/1.1", "\r\n"] {
            assert_eq!(refused(&format!("{line}\r\n\r\n")), (400, "Invalid request."), "{line}");
        }
        for header in ["no colon", ": empty", "A: 1\r\na: 2"] {
            assert_eq!(refused(&format!("GET /api/x HTTP/1.1\r\n{header}\r\n\r\n")).1, "Invalid request headers.", "{header}");
        }
        for (method, header) in [("POST", "A: b"), ("POST", "Content-Length: 65537"), ("POST", "Content-Length: -1"), ("POST", "Content-Length: +1"),
            ("GET", "Transfer-Encoding: chunked"), ("POST", "Content-Length: 99999999999999999999")] {
            assert_eq!(refused(&format!("{method} /api/x HTTP/1.1\r\n{header}\r\n\r\n")).1, "Invalid request body.", "{header}");
        }
        for body in ["[1]", "nope", "\"a\""] {
            assert_eq!(refused(&format!("POST /api/x HTTP/1.1\r\nContent-Length: {}\r\n\r\n{body}", body.len())).1, "Invalid JSON.");
        }
        assert_eq!(refused(&"a".repeat(HEADERS + 1)).1, "Invalid request headers.");
        assert_eq!(refused(&"a".repeat(TOTAL + 1)), (413, "Request too large."));
    }

    #[test]
    fn a_body_is_read_once_it_is_all_there() {
        let head = "POST /api/x HTTP/1.1\r\nContent-Length: 5\r\n\r\n";
        let Request::Incomplete(needed) = parse(head.as_bytes(), "192.0.2.1") else { panic!("not incomplete") };
        assert_eq!(needed, head.len() + 5);
    }

    #[test]
    fn one_device_cannot_use_every_connection() {
        let open = Peers::default();
        let peer = |last| IpAddr::from([192, 0, 2, last]);
        let mut guards: Vec<_> = (0..PER_PEER).map(|_| Visit::from(&open, peer(1)).unwrap()).collect();
        assert!(Visit::from(&open, peer(1)).is_none());
        for last in 2.. {
            if guards.len() == CONNECTIONS { break; }
            guards.extend((0..PER_PEER).map(|_| Visit::from(&open, peer(last)).unwrap()));
        }
        assert!(Visit::from(&open, peer(200)).is_none());
        drop(guards);
        assert!(Visit::from(&open, peer(1)).is_some() && open.lock().unwrap().is_empty());
    }

    #[test]
    fn a_header_cannot_add_lines() {
        let headers = json!({ "Set-Cookie": "a=b", "Bad": "x\r\nY: z" });
        let text = String::from_utf8(response(401, &json!({ "error": "No." }), headers.as_object())).unwrap();
        assert!(text.starts_with("HTTP/1.1 401 Error\r\n") && text.contains("\r\nSet-Cookie: a=b\r\n") && !text.contains("Y: z"));
        assert!(text.ends_with("\r\n\r\n{\"error\":\"No.\"}"));
    }

    /// The phone apps pin the certificate; this accepts any.
    #[derive(Debug)]
    struct Pinned;
    impl ServerCertVerifier for Pinned {
        fn verify_server_cert(&self, _: &CertificateDer, _: &[CertificateDer], _: &ServerName, _: &[u8], _: UnixTime) -> Result<ServerCertVerified, rustls::Error> {
            Ok(ServerCertVerified::assertion())
        }
        fn verify_tls12_signature(&self, _: &[u8], _: &CertificateDer, _: &rustls::DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
            Ok(HandshakeSignatureValid::assertion())
        }
        fn verify_tls13_signature(&self, _: &[u8], _: &CertificateDer, _: &rustls::DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
            Ok(HandshakeSignatureValid::assertion())
        }
        fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
            aws_lc_rs::default_provider().signature_verification_algorithms.supported_schemes()
        }
    }

    /// A phone's side of the connection.
    pub fn client<S: Read + Write>(socket: S) -> StreamOwned<ClientConnection, S> {
        connect(socket, aws_lc_rs::default_provider(), rustls::ALL_VERSIONS)
    }
    fn connect<S: Read + Write>(socket: S, provider: CryptoProvider, versions: &[&'static SupportedProtocolVersion]) -> StreamOwned<ClientConnection, S> {
        let config = ClientConfig::builder_with_provider(provider.into()).with_protocol_versions(versions).unwrap()
            .dangerous().with_custom_certificate_verifier(Arc::new(Pinned)).with_no_client_auth();
        StreamOwned::new(ClientConnection::new(Arc::new(config), ServerName::try_from("kiosk.local").unwrap()).unwrap(), socket)
    }

    #[test]
    fn phones_get_a_post_quantum_group_whenever_they_offer_one() {
        use NamedGroup::{X25519, X25519MLKEM768, secp256r1};
        let identity = Arc::new(Identity::load(&folder("listener")).unwrap());
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let ours = identity.clone();
        thread::spawn(move || {
            for stream in listener.incoming() {
                serve(stream.unwrap(), "192.0.2.1", "network", &ours, |request, _| (200, json!({ "path": request["path"] }), None)).unwrap();
            }
        });
        for (offered, expected, versions) in [
            (vec![X25519MLKEM768, X25519], X25519MLKEM768, rustls::ALL_VERSIONS),
            // A client that would rather use the older one.
            (vec![X25519, secp256r1, X25519MLKEM768], X25519MLKEM768, rustls::ALL_VERSIONS),
            (vec![X25519], X25519, rustls::ALL_VERSIONS),
            (vec![X25519MLKEM768, X25519], X25519, &[&rustls::version::TLS12]),
        ] {
            let mut provider = aws_lc_rs::default_provider();
            provider.kx_groups = offered.iter().map(|name| *aws_lc_rs::ALL_KX_GROUPS.iter().find(|group| group.name() == *name).unwrap()).collect();
            let mut tls = connect(TcpStream::connect(address).unwrap(), provider, versions);
            tls.write_all(b"GET /api/state HTTP/1.1\r\nHost: kiosk\r\n\r\n").unwrap();
            let mut reply = String::new();
            tls.read_to_string(&mut reply).unwrap();
            assert!(reply.ends_with("{\"path\":\"/api/state\"}"), "{reply}");
            assert_eq!(tls.conn.negotiated_key_exchange_group().unwrap().name(), expected);
        }
    }
}
