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

/// Older kiosks left some files readable by others. A broken link or an
/// inaccessible file must never be mistaken for a first start.
pub fn private_file_exists(path: &Path) -> io::Result<bool> {
    let Some(metadata) = missing_is_none(fs::symlink_metadata(path))? else { return Ok(false) };
    if !metadata.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidData, format!("Expected a regular file at {}", path.display())));
    }
    if metadata.permissions().mode() & 0o777 != 0o600 {
        fs::File::open(path)?.set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    Ok(true)
}

impl Storage {
    pub fn open(dir: &Path) -> io::Result<Self> {
        fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
        let storage = Self { dir: dir.into(), update_state: "/run/service-timer-update/state.json".into() };
        for name in ["host.config", "host.oauth", "host.timer.json", "host.timer.json.tmp"] {
            private_file_exists(&storage.known(name, false)?)?;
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
            "host.update" => return Some(self.update_state.clone()),
            _ => return None,
        }))
    }
    fn known(&self, name: &str, write: bool) -> io::Result<PathBuf> {
        self.path(name)
            .filter(|_| !write || name != "host.update")
            .ok_or_else(|| io::Error::new(io::ErrorKind::PermissionDenied, "unknown file"))
    }

    /// Only a missing settings file means first setup. A damaged sign-in
    /// can still be set aside so the operator can sign in again.
    pub fn read(&self, name: &str) -> io::Result<Option<Value>> {
        let path = self.known(name, false)?;
        let Some(bytes) = missing_is_none(fs::read(&path))? else { return Ok(None) };
        let parsed = serde_json::from_slice::<Value>(&bytes);
        if name == "host.config" && !parsed.as_ref().is_ok_and(|value| value.is_object()) {
            // The bridge deliberately hides native errors, so log the remedy here.
            eprintln!("Cannot load config.json. Restore the kiosk settings from a backup.");
            return Err(io::Error::new(io::ErrorKind::InvalidData, "Invalid config.json"));
        }
        match parsed {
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
    fn damaged_settings_stay_in_place_across_restarts() {
        let dir = folder("damaged");
        let config = dir.join("config.json");
        for contents in ["{ half", "null", "[]", "false"] {
            fs::write(&config, contents).unwrap();
            for _ in 0..2 {
                let storage = Storage::open(&dir).unwrap();
                assert_eq!(storage.read("host.config").unwrap_err().kind(), io::ErrorKind::InvalidData);
                assert_eq!(fs::read_to_string(&config).unwrap(), contents);
            }
        }
        fs::write(&config, "{}").unwrap();
        assert_eq!(Storage::open(&dir).unwrap().read("host.config").unwrap(), Some(json!({})));
    }

    #[test]
    fn a_damaged_sign_in_is_set_aside() {
        let dir = folder("damaged-oauth");
        fs::write(dir.join("config.json.pco-credentials"), "{ half").unwrap();
        let storage = Storage::open(&dir).unwrap();
        assert_eq!(storage.read("host.oauth").unwrap(), None);
        assert_eq!(fs::read_to_string(dir.join("config.json.pco-credentials.damaged")).unwrap(), "{ half");
    }
}
