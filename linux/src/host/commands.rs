//! The programs the bundle may start, each with a fixed argument list. Nothing
//! goes through a shell, and a value from a request is only ever one argument.
use serde_json::{Value, json};
use std::{
    env, fs,
    io::{Read, Write},
    path::PathBuf,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const HOTSPOT: &str = "ServiceTimer-FirstRun"; // Also in tv-host/linux/wifi.js.
const OUTPUT_LIMIT: u64 = 1_000_000;
pub const UPDATE_UNIT: &str = "service-timer-update@.service";

pub fn find(program: &str) -> Option<PathBuf> {
    env::split_paths(&env::var_os("PATH")?).map(|dir| dir.join(program)).find(|path| path.is_file())
}

fn text(args: &Value, name: &str, limit: usize) -> Result<String, String> {
    let value = args[name].as_str().ok_or("Missing value.")?;
    if value.len() > limit || value.chars().any(char::is_control) {
        return Err("Invalid value.".into());
    }
    Ok(value.into())
}
/// nmcli would read a name such as `--ask` as an option.
fn network(args: &Value) -> Result<(String, String), String> {
    let (ssid, password) = (text(args, "ssid", 32)?, text(args, "password", 128)?);
    if ssid.is_empty() || ssid.starts_with('-') || password.starts_with('-') {
        return Err("Enter a valid Wi-Fi name and password.".into());
    }
    Ok((ssid, password))
}

/// A network card, or the id of a saved network.
fn word(args: &Value, name: &str) -> Result<String, String> {
    let value = text(args, name, 36)?;
    let plain = value.starts_with(|c: char| c.is_ascii_alphanumeric()) && value.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b));
    if plain { Ok(value) } else { Err("Invalid value.".into()) }
}

pub fn valid_version(version: &str) -> bool {
    let (numbers, beta) = version.split_once('-').map_or((version, None), |(numbers, beta)| (numbers, Some(beta)));
    let numbers: Vec<_> = numbers.split('.').collect();
    version.len() <= 64
        && numbers.len() == 3
        && numbers.iter().all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
        && beta.is_none_or(|beta| {
            beta.starts_with(|c: char| c.is_ascii_alphanumeric()) && beta.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.')
        })
}

struct Plan {
    program: &'static str,
    args: Vec<String>,
    input: &'static str,
    seconds: u64,
    secret: String,
}

fn plan(name: &str, args: &Value) -> Result<Plan, String> {
    let nmcli = |seconds: u64, list: &[&str]| Plan {
        program: "nmcli",
        args: list.iter().map(|item| item.to_string()).collect(),
        input: "",
        seconds,
        secret: String::new(),
    };
    Ok(match name {
        "tv" => Plan {
            program: "cec-client",
            args: ["-s", "-d", "1"].map(String::from).into(),
            input: match args["command"].as_str() {
                Some("status") => "pow 0\n",
                Some("on") => "on 0\n",
                Some("off") => "standby 0\n",
                _ => return Err("Unknown TV command.".into()),
            },
            seconds: 12,
            secret: String::new(),
        },
        "wifi-list" => nmcli(16, &["-t", "-f", "IN-USE,SSID,SIGNAL,SECURITY", "device", "wifi", "list", "--rescan", "yes"]),
        "wifi-current" => nmcli(15, &["-t", "-f", "IN-USE,SSID", "device", "wifi", "list", "--rescan", "no"]),
        "wifi-devices" => nmcli(20, &["-t", "-f", "TYPE,STATE,CONNECTION,DEVICE", "device", "status"]),
        "wifi-saved" => nmcli(15, &["-t", "-f", "UUID,TYPE,NAME", "connection", "show"]),
        "wifi-ssid" => nmcli(15, &["-g", "802-11-wireless.ssid", "connection", "show", "uuid", &word(args, "id")?]),
        "wifi-forget" => nmcli(20, &["connection", "delete", "uuid", &word(args, "id")?]),
        // Also lets NetworkManager try a network again after it gave up.
        "wifi-resume" => nmcli(15, &["--wait", "0", "device", "connect", &word(args, "device")?]),
        "wifi-connect" => {
            let ((ssid, password), profile) = (network(args)?, text(args, "profile", 41)?);
            if !profile.starts_with(&ssid) || profile == ssid {
                return Err("Invalid value.".into());
            }
            // A phone over Bluetooth waits for this, and it has 50 seconds.
            let mut list = vec!["--wait", "28", "device", "wifi", "connect", &ssid, "name", &profile];
            if !password.is_empty() {
                list.extend(["password", &password]);
            }
            Plan { secret: password.clone(), ..nmcli(30, &list) }
        }
        // Never saved, so a restart does not bring it back.
        "hotspot-add" => {
            let (device, (ssid, password)) = (word(args, "device")?, network(args)?);
            let mut list = vec!["connection", "add", "save", "no", "type", "wifi", "ifname", &device, "con-name", HOTSPOT, "autoconnect", "no", "ssid", &ssid,
                "802-11-wireless.mode", "ap", "802-11-wireless.band", "bg", "ipv4.method", "shared", "ipv6.method", "disabled"];
            if !password.is_empty() {
                list.extend(["802-11-wireless-security.key-mgmt", "wpa-psk", "802-11-wireless-security.proto", "rsn", "802-11-wireless-security.pairwise", "ccmp",
                    "802-11-wireless-security.group", "ccmp", "802-11-wireless-security.pmf", "1", "802-11-wireless-security.psk", &password]);
            }
            Plan { secret: password.clone(), ..nmcli(15, &list) }
        }
        "hotspot-start" => nmcli(30, &["--wait", "25", "connection", "up", "id", HOTSPOT]),
        "hotspot-phones" => {
            let args = ["dev", &word(args, "device")?, "station", "dump"].map(String::from).into();
            Plan { program: "iw", args, input: "", seconds: 10, secret: String::new() }
        }
        "hotspot-stop" => nmcli(20, &["connection", "delete", "id", HOTSPOT]),
        "reboot" => Plan { program: "systemctl", args: vec!["reboot".into()], input: "", seconds: 20, secret: String::new() },
        "update" => {
            let version = text(args, "version", 64)?;
            if !valid_version(&version) {
                return Err("Invalid version.".into());
            }
            Plan {
                program: "systemctl",
                args: vec!["start".into(), "--no-block".into(), UPDATE_UNIT.replace('@', &format!("@{version}"))],
                input: "",
                seconds: 20,
                secret: String::new(),
            }
        }
        _ => return Err("Unknown command.".into()),
    })
}

/// Runs one command and always answers with `ok`, `out` and `error`.
pub fn run(name: &str, args: &Value) -> Value {
    let failed = |message: &str| json!({ "ok": false, "out": "", "error": message });
    // A reboot schedule that matches again right after start would never end.
    if name == "reboot" {
        let uptime = fs::read_to_string("/proc/uptime").ok().and_then(|text| text.split('.').next()?.parse::<u64>().ok());
        if uptime.is_none_or(|seconds| seconds < 120) {
            return failed("The computer has just started.");
        }
    }
    match plan(name, args) {
        Ok(plan) => execute(&plan).unwrap_or_else(|error| failed(&error.to_string())),
        Err(message) => failed(&message),
    }
}

fn execute(plan: &Plan) -> std::io::Result<Value> {
    let mut child = Command::new(plan.program)
        .args(&plan.args)
        .env("LC_ALL", "C")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let mut input = child.stdin.take().expect("stdin is piped");
    let collect = |pipe: Box<dyn Read + Send>| {
        thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = pipe.take(OUTPUT_LIMIT).read_to_end(&mut bytes);
            String::from_utf8_lossy(&bytes).into_owned()
        })
    };
    let out = collect(Box::new(child.stdout.take().expect("stdout is piped")));
    let error = collect(Box::new(child.stderr.take().expect("stderr is piped")));
    let _ = input.write_all(plan.input.as_bytes());
    drop(input);

    let deadline = Instant::now() + Duration::from_secs(plan.seconds);
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break Some(status);
        }
        if Instant::now() > deadline {
            child.kill()?;
            child.wait()?;
            break None;
        }
        thread::sleep(Duration::from_millis(40));
    };
    let (out, mut error) = (out.join().unwrap_or_default(), error.join().unwrap_or_default());
    if !plan.secret.is_empty() {
        error = error.replace(&plan.secret, "***");
    }
    let ok = status.is_some_and(|status| status.success());
    let error = match (ok, status) {
        (true, _) => String::new(),
        (_, None) => "This took too long.".into(),
        _ => error.trim().chars().take(400).collect(),
    };
    Ok(json!({ "ok": ok, "out": out, "error": error }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_listed_commands_with_checked_values() {
        for (name, args) in [
            ("sh", json!({})),
            ("tv", json!({ "command": "on 0\nstandby" })),
            ("update", json!({ "version": "1.2.3;reboot" })),
            ("update", json!({ "version": "../../x" })),
            ("wifi-connect", json!({ "ssid": "--ask", "password": "" })),
            ("wifi-connect", json!({ "ssid": "a\nb", "password": "" })),
            ("wifi-connect", json!({ "ssid": "x".repeat(33), "password": "" })),
            ("wifi-connect", json!({ "ssid": "Hall", "password": "" })),
            ("wifi-connect", json!({ "ssid": "Hall", "password": "", "profile": "Hall" })),
            ("wifi-ssid", json!({ "id": "--help" })),
            ("wifi-forget", json!({ "id": "a b" })),
            ("wifi-resume", json!({ "device": "--help" })),
            ("hotspot-phones", json!({})),
            ("hotspot-add", json!({ "device": "wlan0", "ssid": "-a", "password": "" })),
        ] {
            assert!(plan(name, &args).is_err(), "{name} {args}");
            assert_eq!(run(name, &args)["ok"], false);
        }
        let connect = plan("wifi-connect", &json!({ "ssid": "Hall $(x)", "password": "synthetic pass", "profile": "Hall $(x) 1a2b" })).unwrap();
        assert_eq!(connect.args, ["--wait", "28", "device", "wifi", "connect", "Hall $(x)", "name", "Hall $(x) 1a2b", "password", "synthetic pass"]);
        let hotspot = |password: &str| plan("hotspot-add", &json!({ "device": "wlan0", "ssid": "Service Timer A1B2", "password": password })).unwrap();
        assert!(hotspot("").args.windows(2).any(|pair| pair == ["ssid", "Service Timer A1B2"]));
        assert!(!hotspot("").args.concat().contains("security"), "an open network has no security settings");
        assert_eq!(hotspot("synthetic-pass").args.last().unwrap(), "synthetic-pass");
        assert_eq!(hotspot("synthetic-pass").secret, "synthetic-pass");
        assert_eq!(plan("update", &json!({ "version": "2026.8.5-beta.2" })).unwrap().args[2], "service-timer-update@2026.8.5-beta.2.service");
    }

    #[test]
    fn output_errors_and_time_limits() {
        let shell = |script: &str, seconds| Plan {
            program: "sh",
            args: vec!["-c".into(), script.into()],
            input: "pow 0\n",
            seconds,
            secret: "synthetic-pass".into(),
        };
        assert_eq!(execute(&shell("cat", 5)).unwrap(), json!({ "ok": true, "out": "pow 0\n", "error": "" }));
        assert_eq!(execute(&shell("echo bad synthetic-pass >&2; exit 4", 5)).unwrap()["error"], "bad ***");
        assert_eq!(execute(&shell("exec sleep 20", 0)).unwrap()["error"], "This took too long.");
    }
}
