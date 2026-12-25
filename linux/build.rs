//! Bundles the JavaScript host that every Service Timer kiosk shares.
use std::{env, path::Path, process::Command};

fn main() {
    let out = Path::new(&env::var("OUT_DIR").unwrap()).join("host.js");
    println!("cargo:rerun-if-env-changed=SERVICE_TIMER_HOST_JS");
    // Nix builds the bundle first, because a package build has no network.
    if let Ok(ready) = env::var("SERVICE_TIMER_HOST_JS") {
        std::fs::copy(ready, out).expect("SERVICE_TIMER_HOST_JS is not readable");
        return;
    }
    for folder in ["../tv-host", "../server"] {
        println!("cargo:rerun-if-changed={folder}");
    }
    let built = Command::new("node")
        .args(["../tv-host/build.js".as_ref(), out.as_os_str(), "linux".as_ref()])
        .status();
    assert!(built.is_ok_and(|status| status.success()), "Run `npm ci` in the repository root first. The build needs Node.js.");
}
