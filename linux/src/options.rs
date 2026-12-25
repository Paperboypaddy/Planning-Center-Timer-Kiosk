//! Command line and environment. The systemd units and the NixOS module set the
//! variables; a desktop start needs none of them.
use std::{env, path::PathBuf};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
const HELP: &str = "Service Timer kiosk

Usage: service-timer [--windowed | --headless]

  --windowed   show the kiosk screen in a normal window
  --headless   run without a screen; TVs on the network can follow this kiosk
  --version    print the version

Environment:
  SERVICE_TIMER_DATA         folder for settings, accounts and the certificate
  SERVICE_TIMER_PORTS        ports to listen on; phones are told the first (8443)
  SERVICE_TIMER_DEDICATED    1 on a computer that is only a kiosk
  SERVICE_TIMER_PI_SETUP     1 to offer a Wi-Fi hotspot for the first setup
  SERVICE_TIMER_UPDATE_REPO  GitHub repository with releases, as owner/name";

#[derive(Clone, Debug)]
pub struct Options {
    pub data: PathBuf,
    pub headless: bool,
    pub windowed: bool,
    /// The app owns the whole computer: restarts, updates and its own session.
    pub dedicated: bool,
    pub pi_setup: bool,
    pub ports: Vec<u16>,
    pub update_repo: String,
    /// A key from an older installation, used until someone signs in.
    pub legacy_key: Option<String>,
    pub qa: Qa,
}

/// Test switches. A release build ignores the variables behind them.
#[derive(Clone, Copy, Debug, Default)]
pub struct Qa {
    /// Loopback only and not announced on the network.
    pub loopback: bool,
    /// Planning Center answers from the bundle's own synthetic church.
    pub planning_center: bool,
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
                    println!("{HELP}");
                    return Ok(None);
                }
                other => return Err(format!("Unknown option {other}\n\n{HELP}")),
            }
        }
        let ports = text("SERVICE_TIMER_PORTS").unwrap_or_else(|| "8443".into());
        let update_repo = text("SERVICE_TIMER_UPDATE_REPO").unwrap_or_else(|| "Paperboypaddy/Planning-Center-Timer-Kiosk".into());
        if !valid_repo(&update_repo) {
            return Err("SERVICE_TIMER_UPDATE_REPO must look like owner/name.".into());
        }
        let test_build = cfg!(any(debug_assertions, feature = "qa"));
        let test_data = text("SERVICE_TIMER_QA_DATA").filter(|_| test_build);
        let data = test_data
            .clone()
            .or_else(|| text("SERVICE_TIMER_DATA"))
            .map(PathBuf::from)
            .or_else(|| text("XDG_DATA_HOME").map(|dir| PathBuf::from(dir).join("service-timer")))
            .or_else(|| text("HOME").map(|dir| PathBuf::from(dir).join(".local/share/service-timer")))
            .filter(|dir| dir.is_absolute())
            .ok_or("Set SERVICE_TIMER_DATA to a folder.")?;
        Ok(Some(Self {
            data,
            headless,
            windowed,
            dedicated: flag("SERVICE_TIMER_DEDICATED"),
            pi_setup: flag("SERVICE_TIMER_PI_SETUP"),
            ports: parse_ports(&ports).ok_or("SERVICE_TIMER_PORTS must list up to four port numbers.")?,
            update_repo,
            legacy_key: text("KIOSK_PCO_API_KEY"),
            qa: Qa { loopback: test_data.is_some(), planning_center: test_build && flag("SERVICE_TIMER_QA_SYNTHETIC_PCO") },
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ports_and_repositories_are_checked() {
        assert_eq!(parse_ports("8443, 443"), Some(vec![8443, 443]));
        for bad in ["", "0", "65536", "443;1", "1,2,3,4,5"] {
            assert_eq!(parse_ports(bad), None, "{bad}");
        }
        assert!(valid_repo("example/kiosk-1.x"));
        for bad in ["example", "example/kiosk/..", "../x", "a/b?c", "/b"] {
            assert!(!valid_repo(bad), "{bad}");
        }
    }
}
