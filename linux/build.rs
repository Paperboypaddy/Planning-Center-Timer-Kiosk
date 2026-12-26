//! Bundles the JavaScript host that every Service Timer kiosk shares.
use std::{env, path::Path, process::Command};

fn main() {
    let out = env::var("OUT_DIR").unwrap();
    let out = Path::new(&out);
    println!("cargo:rerun-if-env-changed=SERVICE_TIMER_HOST_JS");
    // Nix builds the bundle first, because a package build has no network.
    if let Ok(ready) = env::var("SERVICE_TIMER_HOST_JS") {
        for file in ["host.js", "host-qa.js"] {
            std::fs::copy(&ready, out.join(file)).expect("SERVICE_TIMER_HOST_JS is not readable");
        }
        return;
    }
    for folder in ["../tv-host", "../server"] {
        println!("cargo:rerun-if-changed={folder}");
    }
    // cargo test --release still needs a synthetic host. Only the selected
    // bundle is compiled into each executable.
    for file in ["host.js", "host-qa.js"] {
        let mut build = Command::new("node");
        build.arg("../tv-host/build.js").arg(out.join(file)).arg("linux");
        if file == "host.js" {
            build.arg("--release");
        }
        assert!(build.status().is_ok_and(|status| status.success()), "Run `npm ci` in the repository root first. The build needs Node.js.");
    }
}
