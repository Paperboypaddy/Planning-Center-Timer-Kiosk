import Foundation

/// ContinuousClock advances during sleep. Only network snapshots need an
/// estimate of transit time. A local host takes its sample after queueing.
struct SnapshotTime {
  private let requested: ContinuousClock.Instant
  private let sampled: ContinuousClock.Instant

  init(sent: ContinuousClock.Instant? = nil, received: ContinuousClock.Instant = ContinuousClock().now) {
    requested = sent ?? received
    sampled = requested.advanced(by: requested.duration(to: received) / 2)
  }

  func age(at now: ContinuousClock.Instant = ContinuousClock().now) -> TimeInterval {
    let duration = sampled.duration(to: now).components
    return max(0, Double(duration.seconds) + Double(duration.attoseconds) / 1e18)
  }

  /// For freshness use the oldest possible sample, including the request itself.
  func isFresh(at now: ContinuousClock.Instant = ContinuousClock().now) -> Bool {
    requested.duration(to: now) < .seconds(10)
  }
}
