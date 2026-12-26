//! The host and both Linux windows count time across suspend.
use nix::{
    sys::time::TimeValLike,
    time::{ClockId, clock_gettime},
};
use std::time::{Duration, Instant};

pub fn elapsed_ms() -> nix::Result<i64> {
    Ok(clock_gettime(ClockId::CLOCK_BOOTTIME)?.num_milliseconds())
}

#[derive(Clone, Copy)]
pub struct SnapshotTime {
    boot_ms: Option<i64>,
    awake: Instant,
}

impl SnapshotTime {
    pub fn now() -> Self {
        Self {
            boot_ms: elapsed_ms().ok(),
            awake: Instant::now(),
        }
    }

    pub fn elapsed(self) -> Duration {
        Self::now().since(self)
    }

    fn since(self, earlier: Self) -> Duration {
        match (earlier.boot_ms, self.boot_ms) {
            (Some(start), Some(end)) if end >= start => Duration::from_millis((end - start) as u64),
            // Instant excludes suspend but still ticks if the kernel clock is unavailable.
            _ => self.awake.saturating_duration_since(earlier.awake),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_age_includes_sleep_even_when_the_ui_did_not_tick() {
        let start = SnapshotTime {
            boot_ms: Some(5000),
            awake: Instant::now(),
        };
        let wake = SnapshotTime {
            boot_ms: Some(65010),
            awake: start.awake + Duration::from_millis(10),
        };
        assert_eq!(wake.since(start), Duration::from_millis(60010));
        let unavailable = SnapshotTime {
            boot_ms: None,
            ..wake
        };
        assert_eq!(unavailable.since(start), Duration::from_millis(10));
        assert_eq!(start.since(wake), Duration::ZERO);
    }
}
