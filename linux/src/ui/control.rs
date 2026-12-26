//! The controller identity belongs to the current session. A displayed name
//! can be shared by more than one device, so it cannot establish ownership.
use crate::i18n::{self, tr};
use serde_json::{Value, json};

#[derive(Clone, Copy)]
pub struct Control<'a> {
    revision: Option<&'a str>,
    pub enabled: bool,
    pub mine: bool,
    pub holder: Option<&'a str>,
}

impl<'a> Control<'a> {
    pub fn read(value: &'a Value) -> Self {
        Self {
            revision: value["revision"].as_str(),
            enabled: value["enabled"] == true,
            mine: value["mine"] == true,
            holder: value["holder"].as_str(),
        }
    }

    pub fn available(self) -> bool {
        self.revision.is_some()
    }

    pub fn can_operate(self) -> bool {
        !self.enabled || self.mine
    }

    pub fn permits(self, action: &str) -> bool {
        self.can_operate() || action == "hold"
    }

    pub fn can_toggle_cues(self, cues_on: bool, configured: bool) -> bool {
        cues_on || (configured && self.can_operate())
    }

    pub fn banner(self) -> (String, &'static str) {
        if self.mine {
            (
                tr("This kiosk controls the timer.").into(),
                tr("Release control"),
            )
        } else if let Some(name) = self.holder {
            (i18n::remote_control(name), tr("Release control…"))
        } else {
            (tr("No one controls the timer.").into(), tr("Take control"))
        }
    }

    /// Take a snapshot before any confirmation. A handover during the dialog
    /// must not release the new controller.
    pub fn request(self, setting: bool) -> Option<Value> {
        let action = match (setting, self.enabled) {
            (true, false) => "enable",
            (true, true) => "disable",
            (false, false) => return None,
            (false, true) if self.mine || self.holder.is_some() => "release",
            (false, true) => "take",
        };
        Some(json!({ "action": action, "revision": self.revision? }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_and_older_kiosks_allow_playback() {
        let legacy = Control::read(&Value::Null);
        assert!(legacy.can_operate());
        assert!(!legacy.available());
        assert_eq!(legacy.request(true), None);
        let shared = json!({ "revision": "a", "enabled": false });
        let shared = Control::read(&shared);
        assert!(shared.can_operate());
        assert_eq!(
            shared.request(true),
            Some(json!({ "action": "enable", "revision": "a" }))
        );
        assert_eq!(shared.request(false), None);
    }

    #[test]
    fn taking_control_is_explicit_even_before_loading_a_plan() {
        let free = json!({ "revision": "b", "enabled": true, "holder": null, "mine": false });
        let free = Control::read(&free);
        assert!(!free.permits("load"));
        assert_eq!(free.banner().1, tr("Take control"));
        assert_eq!(
            free.request(false),
            Some(json!({ "action": "take", "revision": "b" }))
        );
        let mine =
            json!({ "revision": "c", "enabled": true, "holder": "This kiosk", "mine": true });
        let mine = Control::read(&mine);
        assert!(mine.permits("load") && mine.permits("releaseHold"));
        assert!(mine.can_toggle_cues(false, true));
        assert_eq!(
            mine.request(false),
            Some(json!({ "action": "release", "revision": "c" }))
        );
        assert_eq!(
            mine.request(true),
            Some(json!({ "action": "disable", "revision": "c" }))
        );
    }

    #[test]
    fn a_matching_name_is_not_ownership_and_safety_actions_stay_available() {
        let other =
            json!({ "revision": "d", "enabled": true, "holder": "This kiosk", "mine": false });
        let other = Control::read(&other);
        assert!(other.permits("hold"));
        assert!(other.can_toggle_cues(true, false));
        assert!(!other.can_toggle_cues(false, true));
        for action in [
            "start",
            "pause",
            "load",
            "adjust",
            "cue",
            "undo",
            "releaseHold",
            "settings",
        ] {
            assert!(!other.permits(action), "{action}");
        }
        assert_eq!(other.banner().1, tr("Release control…"));
        assert_eq!(
            other.request(false),
            Some(json!({ "action": "release", "revision": "d" }))
        );
    }
}
