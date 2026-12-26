//! Command line and environment. The systemd units and the NixOS module set the
//! variables; a desktop start needs none of them.
use crate::i18n::{self, tr};
use std::{env, path::PathBuf};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

fn help() -> String {
    let mut lines = vec![
        tr("Service Timer kiosk").to_owned(),
        format!("\n{}: service-timer [--windowed | --headless]\n", tr("Usage")),
    ];
    for (flag, description) in [
        ("--windowed", tr("show the kiosk screen in a normal window")),
        ("--headless", tr("run without a screen so TVs on the network can follow this kiosk")),
        ("--version", tr("print the version")),
    ] {
        lines.push(format!("  {flag:13}{description}"));
    }
    lines.push(format!("\n{}:", tr("Environment")));
    for (name, description) in [
        ("SERVICE_TIMER_DATA", tr("folder for settings, accounts and the certificate")),
        ("SERVICE_TIMER_PORTS", tr("listening ports, with the first (8443) announced to phones")),
        ("SERVICE_TIMER_DEDICATED", tr("1 on a computer that is only a kiosk")),
        ("SERVICE_TIMER_SETUP", tr("network setup by phone (auto, bluetooth, hotspot, off)")),
        ("SERVICE_TIMER_UPDATE_REPO", tr("GitHub repository with releases, as owner/name")),
    ] {
        lines.push(format!("  {name:27}{description}"));
    }
    lines.join("\n")
}

#[derive(Clone, Debug)]
pub struct Options {
    pub data: PathBuf,
    pub headless: bool,
    pub windowed: bool,
    /// The app owns the whole computer: restarts, updates and its own session.
    pub dedicated: bool,
    /// auto, bluetooth, hotspot or off. See docs/NETWORK-SETUP.md.
    pub setup: &'static str,
    pub ports: Vec<u16>,
    pub update_repo: String,
    /// A key from an older installation, used until someone signs in.
    pub legacy_key: Option<String>,
    pub qa: Qa,
}

/// Test switches. A release build ignores the variables behind them.
#[derive(Clone, Debug, Default)]
pub struct Qa {
    /// Loopback only and not announced on the network.
    pub loopback: bool,
    /// Planning Center answers from the bundle's own synthetic church.
    pub planning_center: bool,
    /// While this file exists, its lines are the only addresses. A line
    /// `bluetooth` stands for a Bluetooth adapter that works.
    pub network: Option<PathBuf>,
    /// A network card that does not count, so that a runner can lose its network.
    pub without: Option<String>,
}

fn text(name: &str) -> Option<String> {
    env::var(name).ok().filter(|value| !value.is_empty())
}
fn flag(name: &str) -> bool {
    text(name).as_deref() == Some("1")
}

pub fn parse_ports(list: &str) -> Option<Vec<u16>> {
    let ports: Option<Vec<u16>> = list.split(',').map(|port| port.trim().parse().ok().filter(|port| *port > 0)).collect();
    ports.filter(|ports| ports.len() <= 4)
}

/// Anything else, also from an older installation, means auto.
fn parse_setup(value: Option<&str>) -> &'static str {
    let known = ["auto", "bluetooth", "hotspot", "off"].into_iter().find(|known| value.is_none_or(|value| value == *known));
    known.unwrap_or_else(|| {
        eprintln!("{}", tr("SERVICE_TIMER_SETUP must be auto, bluetooth, hotspot or off. Using auto."));
        "auto"
    })
}

fn valid_repo(repo: &str) -> bool {
    let part = |part: &str| {
        !part.is_empty() && !part.starts_with('.') && part.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
    };
    repo.split_once('/').is_some_and(|(owner, name)| part(owner) && part(name))
}

impl Options {
    /// None when the arguments only asked for text that is now printed.
    pub fn read() -> Result<Option<Self>, String> {
        let (mut headless, mut windowed) = (false, false);
        for argument in env::args().skip(1) {
            match argument.as_str() {
                "--headless" => headless = true,
                "--windowed" => windowed = true,
                "--version" => {
                    println!("{VERSION}");
                    return Ok(None);
                }
                "--help" | "-h" => {
                    println!("{}", help());
                    return Ok(None);
                }
                other => return Err(format!("{}\n\n{}", i18n::unknown_option(other), help())),
            }
        }
        let ports = text("SERVICE_TIMER_PORTS").unwrap_or_else(|| "8443".into());
        let update_repo = text("SERVICE_TIMER_UPDATE_REPO").unwrap_or_else(|| "Paperboypaddy/Planning-Center-Timer-Kiosk".into());
        if !valid_repo(&update_repo) {
            return Err(tr("SERVICE_TIMER_UPDATE_REPO must look like owner/name.").into());
        }
        let test_build = cfg!(any(debug_assertions, feature = "qa"));
        let test_value = |name| if test_build { text(name) } else { None };
        let test_data = test_value("SERVICE_TIMER_QA_DATA");
        let data = test_data
            .clone()
            .or_else(|| text("SERVICE_TIMER_DATA"))
            .map(PathBuf::from)
            .or_else(|| text("XDG_DATA_HOME").map(|dir| PathBuf::from(dir).join("service-timer")))
            .or_else(|| text("HOME").map(|dir| PathBuf::from(dir).join(".local/share/service-timer")))
            .filter(|dir| dir.is_absolute())
            .ok_or(tr("Set SERVICE_TIMER_DATA to a folder."))?;
        Ok(Some(Self {
            data,
            headless,
            windowed,
            dedicated: flag("SERVICE_TIMER_DEDICATED"),
            setup: parse_setup(text("SERVICE_TIMER_SETUP").as_deref()),
            ports: parse_ports(&ports).ok_or(tr("SERVICE_TIMER_PORTS must list up to four port numbers."))?,
            update_repo,
            legacy_key: text("KIOSK_PCO_API_KEY"),
            qa: Qa {
                loopback: test_data.is_some(),
                planning_center: test_build && flag("SERVICE_TIMER_QA_SYNTHETIC_PCO"),
                network: test_value("SERVICE_TIMER_QA_NETWORK").map(PathBuf::from),
                without: test_value("SERVICE_TIMER_QA_WITHOUT"),
            },
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn translated_help_preserves_command_line_options() {
        let help = help();
        assert!(help.starts_with(if i18n::language() == "es" { "Quiosco de Service Timer" } else { "Service Timer kiosk" }));
        for token in ["service-timer", "--windowed", "--headless", "--version", "SERVICE_TIMER_PORTS", "auto, bluetooth, hotspot, off"] {
            assert!(help.contains(token), "{token}");
        }
    }

    #[test]
    fn ports_and_repositories_are_checked() {
        assert_eq!(parse_ports("8443, 443"), Some(vec![8443, 443]));
        for bad in ["", "0", "65536", "443;1", "1,2,3,4,5"] {
            assert_eq!(parse_ports(bad), None, "{bad}");
        }
        assert_eq!([None, Some("hotspot"), Some("off"), Some("1"), Some("Bluetooth")].map(parse_setup), ["auto", "hotspot", "off", "auto", "auto"]);
        assert!(valid_repo("example/kiosk-1.x"));
        for bad in ["example", "example/kiosk/..", "../x", "a/b?c", "/b"] {
            assert!(!valid_repo(bad), "{bad}");
        }
    }
}
