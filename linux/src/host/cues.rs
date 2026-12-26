//! ProPresenter's local HTTP interface. Keep this separate from the HTTPS
//! client that handles Planning Center credentials and checks for updates.
use serde_json::Value;
use std::{
    net::{Ipv4Addr, SocketAddrV4},
    time::Duration,
};

const FAILED: &str = "ProPresenter request failed.";
const STAGE: &str = "/v1/stage/message";

enum Action<'a> {
    Macro(&'a str),
    TimerStart(&'a str),
    TimerStop(&'a str),
    Show(&'a str),
    Clear,
}

fn request(args: &Value) -> Option<(SocketAddrV4, Action<'_>)> {
    let address = args["address"].as_str()?.parse::<Ipv4Addr>().ok()?;
    let port = u16::try_from(args["port"].as_u64()?).ok()?;
    if !address.is_private() || port == 0 {
        return None;
    }
    let body = args["body"].as_str()?;
    let action = match (args["method"].as_str()?, args["path"].as_str()?) {
        ("GET", path) if body.is_empty() => {
            let (kind, rest) = path.strip_prefix("/v1/")?.split_once('/')?;
            let (id, verb) = rest.split_once('/')?;
            if !(1..=80).contains(&id.len())
                || !id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            {
                return None;
            }
            match (kind, verb) {
                ("macro", "trigger") => Action::Macro(id),
                ("timer", "start") => Action::TimerStart(id),
                ("timer", "stop") => Action::TimerStop(id),
                _ => return None,
            }
        }
        ("PUT", STAGE)
            if !body.trim().is_empty() && !body.contains('\0') && body.chars().count() <= 180 =>
        {
            Action::Show(body)
        }
        ("DELETE", STAGE) if body.is_empty() => Action::Clear,
        _ => return None,
    };
    Some((SocketAddrV4::new(address, port), action))
}

pub fn send(args: &Value) -> Result<(), &'static str> {
    let (target, action) = request(args).ok_or(FAILED)?;
    deliver(target, action)
}

fn deliver(target: SocketAddrV4, action: Action<'_>) -> Result<(), &'static str> {
    let agent = ureq::Agent::config_builder()
        .proxy(None)
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(2)))
        .build()
        .new_agent();
    let response = match action {
        Action::Macro(id) => agent
            .get(format!("http://{target}/v1/macro/{id}/trigger"))
            .call(),
        Action::TimerStart(id) => agent
            .get(format!("http://{target}/v1/timer/{id}/start"))
            .call(),
        Action::TimerStop(id) => agent
            .get(format!("http://{target}/v1/timer/{id}/stop"))
            .call(),
        Action::Show(text) => agent
            .put(format!("http://{target}{STAGE}"))
            .header("Content-Type", "text/plain; charset=utf-8")
            .send(text),
        Action::Clear => agent.delete(format!("http://{target}{STAGE}")).call(),
    }
    .map_err(|_| FAILED)?;
    // Never read or forward a device's response body.
    if response.status().is_success() {
        Ok(())
    } else {
        Err(FAILED)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
        thread,
    };

    fn example() -> Value {
        json!({ "address": "192.168.1.7", "port": 1025, "method": "GET", "path": "/v1/macro/Intro_1-A/trigger", "body": "" })
    }

    #[test]
    fn only_private_ipv4_literals_and_valid_ports() {
        let mut args = example();
        for address in ["10.1.2.3", "172.16.1.1", "172.31.1.1", "192.168.44.9"] {
            args["address"] = address.into();
            assert!(request(&args).is_some());
        }
        for address in [
            "127.0.0.1",
            "0.0.0.0",
            "169.254.1.1",
            "172.15.0.1",
            "172.32.0.1",
            "192.0.2.1",
            "::1",
            "::ffff:10.0.0.1",
            "192.168.1.09",
            "10.1",
            "example.test",
            "10.1.2.3:80",
            "10.1.2.3@host",
        ] {
            args["address"] = address.into();
            assert!(request(&args).is_none(), "{address}");
        }
        args = example();
        for port in [json!(0), json!(-1), json!(65536), json!(1.5), json!("8000")] {
            args["port"] = port;
            assert!(request(&args).is_none());
        }
        for port in [1, 65535] {
            args["port"] = port.into();
            assert_eq!(request(&args).unwrap().0.port(), port);
        }
    }

    #[test]
    fn only_macros_timers_and_stage_messages() {
        let mut args = example();
        for (kind, verb) in [("macro", "trigger"), ("timer", "start"), ("timer", "stop")] {
            args["path"] = format!("/v1/{kind}/{}/{verb}", "a".repeat(80)).into();
            assert!(request(&args).is_some());
            for id in ["", "a/b", "..", "a?b", "%2F", "a\r\n", "ä", &"a".repeat(81)] {
                args["path"] = format!("/v1/{kind}/{id}/{verb}").into();
                assert!(request(&args).is_none());
            }
        }
        for (method, path, body) in [
            ("GET", STAGE, ""),
            ("GET", "/v1/macro/123/trigger", "data"),
            ("GET", "/v1/macro/123/trigger?x", ""),
            ("GET", "/v1/timer/123/start", "data"),
            ("GET", "/v1/timer/123/stop?x", ""),
            ("GET", "/v1/timer/123/start/", ""),
            ("GET", "/v1/macro/123/start", ""),
            ("GET", "/v1/timer/123/trigger", ""),
            ("GET", "/v1/timer/123/reset", ""),
            ("PUT", "/v1/timer/123/start", ""),
            ("DELETE", "/v1/timer/123/stop", ""),
            ("PUT", "/v1/macro/123/trigger", "Hello"),
            ("PUT", STAGE, "  "),
            ("PUT", STAGE, &"💬".repeat(181)),
            ("PUT", STAGE, "a\0b"),
            ("PUT", STAGE, &"a".repeat(181)),
            ("POST", STAGE, "Hello"),
            ("DELETE", STAGE, "data"),
        ] {
            args["method"] = method.into();
            args["path"] = path.into();
            args["body"] = body.into();
            assert!(request(&args).is_none());
        }
        args["method"] = "PUT".into();
        args["body"] = "💬".repeat(180).into();
        assert!(request(&args).is_some());
    }

    #[test]
    fn fake_presenter_receives_only_the_action_and_must_return_success() {
        for (method, path, body, status, ok) in [
            ("GET", "/v1/macro/Intro_1-A/trigger", "", 204, true),
            ("GET", "/v1/timer/Timer_1-A/start", "", 200, true),
            ("GET", "/v1/timer/Timer_1-A/stop", "", 204, true),
            ("GET", "/v1/timer/unknown/start", "", 404, false),
            ("PUT", STAGE, "Act II 🎭", 200, true),
            ("DELETE", STAGE, "", 202, true),
            ("GET", "/v1/macro/Intro_1-A/trigger", "", 302, false),
            ("PUT", STAGE, "Hello", 503, false),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let target =
                SocketAddrV4::new(Ipv4Addr::LOCALHOST, listener.local_addr().unwrap().port());
            let server = thread::spawn(move || {
                let mut stream = BufReader::new(listener.accept().unwrap().0);
                stream
                    .get_ref()
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut lines = stream.by_ref().lines();
                assert_eq!(
                    lines.next().unwrap().unwrap(),
                    format!("{method} {path} HTTP/1.1")
                );
                let headers = lines
                    .map(Result::unwrap)
                    .take_while(|line| !line.is_empty())
                    .collect::<Vec<_>>()
                    .join("\n")
                    .to_ascii_lowercase();
                assert!(!headers.contains("authorization:") && !headers.contains("cookie:"));
                if !body.is_empty() {
                    assert!(headers.contains("content-type: text/plain; charset=utf-8"));
                    assert!(headers.contains(&format!("content-length: {}", body.len())));
                    let mut bytes = vec![0; body.len()];
                    stream.read_exact(&mut bytes).unwrap();
                    assert_eq!(bytes, body.as_bytes());
                }
                write!(stream.get_mut(), "HTTP/1.1 {status} Reply\r\nLocation: http://{target}/other\r\nContent-Length: 0\r\n\r\n").unwrap();
                listener
            });
            let mut args = example();
            args["method"] = method.into();
            args["path"] = path.into();
            args["body"] = body.into();
            args["headers"] = json!({ "Authorization": "synthetic", "Cookie": "synthetic" });
            let (_, action) = request(&args).unwrap();
            assert_eq!(deliver(target, action).is_ok(), ok);
            let listener = server.join().unwrap();
            listener.set_nonblocking(true).unwrap();
            assert_eq!(
                listener.accept().unwrap_err().kind(),
                std::io::ErrorKind::WouldBlock
            );
        }
    }
}
