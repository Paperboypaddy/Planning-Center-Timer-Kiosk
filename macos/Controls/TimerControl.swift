import Foundation

struct TimerControl {
  let revision: String
  let enabled, mine: Bool
  let holder: String?

  init?(_ value: JSON?) {
    guard let value, let revision = value["revision"] as? String,
      let enabled = value["enabled"] as? Bool else { return nil }
    self.revision = revision
    self.enabled = enabled
    holder = value["holder"] as? String
    mine = value["mine"] as? Bool == true
  }

  var allowsPlayback: Bool { !enabled || mine }
  var status: String {
    if !enabled { return kioskText("Shared control") }
    if mine { return kioskText("You have control") }
    return holder.map { kioskText("%@ has control", $0) } ?? kioskText("No one has control")
  }

  func handoff(role: String) -> String? {
    guard enabled, role == "admin" || role == "operator" else { return nil }
    if mine { return "release" }
    if holder == nil { return "take" }
    return role == "admin" ? "release" : nil
  }
}
