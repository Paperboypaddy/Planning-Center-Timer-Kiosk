//! Settings and sign-ins as files that only this app's account can read. The
//! names match older Linux kiosks, so an existing folder keeps working.
use serde_json::Value;
use std::{
    fs, io,
    io::Write,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
};

pub struct Storage {
    dir: PathBuf,
    update_state: PathBuf,
}

/// Replaces a file in one step, so a power cut leaves the old or the new one.
pub fn write_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut name = path.file_name().unwrap_or_default().to_owned();
    name.push(".new");
    let temporary = path.with_file_name(name);
    let _ = fs::remove_file(&temporary);
    let mut file = fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&temporary)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    fs::rename(&temporary, path)?;
    if let Some(dir) = path.parent() {
        fs::File::open(dir)?.sync_all()?;
    }
    Ok(())
}

fn missing_is_none<T>(result: io::Result<T>) -> io::Result<Option<T>> {
    match result {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        other => other.map(Some),
    }
}

impl Storage {
    pub fn open(dir: &Path) -> io::Result<Self> {
        fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
        let storage = Self { dir: dir.into(), update_state: "/run/service-timer-update/state.json".into() };
        // Older releases left some of these readable by others.
        for name in ["host.config", "host.oauth", "host.timer.json"] {
            if let Some(path) = storage.path(name).filter(|path| path.is_file()) {
                fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
            }
        }
        Ok(storage)
    }

    /// The only names the bundle can use.
    fn path(&self, name: &str) -> Option<PathBuf> {
        Some(self.dir.join(match name {
            "host.config" => "config.json",
            "host.oauth" => "config.json.pco-credentials",
            "host.timer.json" => "config.json.timer.json",
            "host.timer.json.tmp" => "config.json.timer.json.tmp",
            "host.wifi" => "config.json.wifi-pending",
            "host.update" => return Some(self.update_state.clone()),
            _ => return None,
        }))
    }
    fn known(&self, name: &str, write: bool) -> io::Result<PathBuf> {
        self.path(name)
            .filter(|_| !write || name != "host.update")
            .ok_or_else(|| io::Error::new(io::ErrorKind::PermissionDenied, "unknown file"))
    }

    /// None when there is no file. A damaged settings file is kept beside the
    /// new one, so nothing is lost without a trace.
    pub fn read(&self, name: &str) -> io::Result<Option<Value>> {
        let path = self.known(name, false)?;
        let Some(bytes) = missing_is_none(fs::read(&path))? else { return Ok(None) };
        match serde_json::from_slice(&bytes) {
            Ok(value) => Ok(Some(value)),
            Err(_) => {
                eprintln!("A saved file could not be read. Service Timer kept a copy and starts without it.");
                let mut copy = path.clone().into_os_string();
                copy.push(".damaged");
                fs::rename(&path, copy)?;
                Ok(None)
            }
        }
    }
    pub fn save(&self, name: &str, value: &Value) -> io::Result<()> {
        write_private(&self.known(name, true)?, format!("{value:#}\n").as_bytes())
    }
    pub fn remove(&self, name: &str) -> io::Result<()> {
        missing_is_none(fs::remove_file(self.known(name, true)?)).map(drop)
    }
    pub fn exists(&self, name: &str) -> io::Result<bool> {
        Ok(self.known(name, false)?.is_file())
    }
    pub fn read_text(&self, name: &str) -> io::Result<String> {
        fs::read_to_string(self.known(name, false)?)
    }
    pub fn write_text(&self, name: &str, text: &str) -> io::Result<()> {
        write_private(&self.known(name, true)?, text.as_bytes())
    }
    pub fn rename(&self, from: &str, to: &str) -> io::Result<()> {
        fs::rename(self.known(from, true)?, self.known(to, true)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::tests::folder;
    use serde_json::json;

    #[test]
    fn files_are_private_and_names_are_fixed() {
        let dir = folder("storage");
        fs::write(dir.join("config.json"), r#"{"services":[]}"#).unwrap();
        fs::set_permissions(dir.join("config.json"), fs::Permissions::from_mode(0o644)).unwrap();
        let storage = Storage::open(&dir).unwrap();
        assert_eq!(storage.read("host.config").unwrap(), Some(json!({ "services": [] })));
        storage.save("host.oauth", &json!({ "refreshToken": "synthetic" })).unwrap();
        for file in ["config.json", "config.json.pco-credentials"] {
            assert_eq!(fs::metadata(dir.join(file)).unwrap().permissions().mode() & 0o777, 0o600, "{file}");
        }
        storage.write_text("host.timer.json.tmp", "{}").unwrap();
        storage.rename("host.timer.json.tmp", "host.timer.json").unwrap();
        assert!(storage.exists("host.timer.json").unwrap());
        assert_eq!(storage.read_text("host.timer.json").unwrap(), "{}");
        storage.remove("host.oauth").unwrap();
        storage.remove("host.oauth").unwrap();
        assert_eq!(storage.read("host.oauth").unwrap(), None);
        for name in ["../config.json", "tls/kiosk-key.pem", "host.update", ""] {
            assert!(storage.write_text(name, "x").is_err(), "{name}");
        }
        assert_eq!(fs::read_dir(&dir).unwrap().filter(|e| e.as_ref().unwrap().path().extension().is_some_and(|x| x == "new")).count(), 0);
    }

    #[test]
    fn a_damaged_file_is_set_aside() {
        let dir = folder("damaged");
        fs::write(dir.join("config.json"), "{ half").unwrap();
        let storage = Storage::open(&dir).unwrap();
        assert_eq!(storage.read("host.config").unwrap(), None);
        assert_eq!(fs::read_to_string(dir.join("config.json.damaged")).unwrap(), "{ half");
    }
}
